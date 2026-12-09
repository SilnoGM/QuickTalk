import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { AppError } from '../errors.js';
import { removeQuietly } from './fs.js';

const execFileAsync = promisify(execFile);

const probeTimeoutMs = 5_000;
const coverTimeoutMs = 10_000;
// ffmpeg 抽帧是 CPU 密集操作，NAS 上同时跑太多会把整机拖慢。
const maxConcurrent = 2;

let running = 0;
const waiting: Array<() => void> = [];

async function withSlot<T>(task: () => Promise<T>): Promise<T> {
  if (running >= maxConcurrent) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  running += 1;
  try {
    return await task();
  } finally {
    running -= 1;
    waiting.shift()?.();
  }
}

export type VideoMeta = {
  width: number | null;
  height: number | null;
  durationMs: number | null;
};

function positiveInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : null;
}

export async function probeVideo(filePath: string): Promise<VideoMeta> {
  let stdout: string;
  try {
    const result = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height:format=duration',
        '-of',
        'json',
        filePath
      ],
      { timeout: probeTimeoutMs, maxBuffer: 1024 * 1024 }
    );
    stdout = result.stdout;
  } catch {
    throw new AppError(422, 'VIDEO_PROBE_FAILED', '无法读取视频信息');
  }

  let parsed: {
    streams?: Array<{ width?: number; height?: number }>;
    format?: { duration?: string };
  };
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new AppError(422, 'VIDEO_PROBE_FAILED', '无法读取视频信息');
  }

  const stream = parsed.streams?.[0];
  const seconds = Number(parsed.format?.duration);
  return {
    width: positiveInt(stream?.width),
    height: positiveInt(stream?.height),
    durationMs:
      Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : null
  };
}

async function runCover(filePath: string, target: string, seekSeconds: number) {
  await execFileAsync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-nostdin',
      '-ss',
      seekSeconds.toFixed(3),
      '-i',
      filePath,
      '-frames:v',
      '1',
      '-vf',
      'scale=480:-2',
      '-q:v',
      '4',
      '-f',
      'mjpeg',
      '-y',
      target
    ],
    { timeout: coverTimeoutMs, maxBuffer: 1024 * 1024 }
  );
  const stat = await fs.stat(target).catch(() => null);
  if (!stat || stat.size === 0) {
    throw new Error('EMPTY_COVER');
  }
}

/**
 * 抽取视频封面到 targetPath。
 * 优先取第 1 秒（或时长的 10%）的关键帧；部分容器/编码在跳转点取不到帧时回退到首帧。
 */
export async function extractVideoCover(
  filePath: string,
  targetPath: string,
  durationMs: number | null
) {
  const dir = path.dirname(targetPath);
  const temp = path.join(dir, `.${randomUUID()}.cover`);
  const preferred = durationMs && durationMs > 0 ? Math.min(1, (durationMs / 1000) * 0.1) : 0;
  const attempts = preferred > 0 ? [preferred, 0] : [0];

  try {
    await withSlot(async () => {
      for (const seek of attempts) {
        try {
          await runCover(filePath, temp, seek);
          return;
        } catch {
          await removeQuietly(temp);
        }
      }
      throw new AppError(422, 'VIDEO_COVER_FAILED', '视频封面生成失败');
    });
    await fs.rename(temp, targetPath);
  } catch (error) {
    await removeQuietly(temp);
    if (error instanceof AppError) throw error;
    throw new AppError(422, 'VIDEO_COVER_FAILED', '视频封面生成失败');
  }
}
