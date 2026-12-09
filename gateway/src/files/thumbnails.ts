import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { eq } from 'drizzle-orm';
import type { AppConfig } from '../config.js';
import { files, type FileRow } from '../db/schema.js';
import type { AppDb } from '../db/types.js';
import { AppError } from '../errors.js';
import { removeQuietly, resolveFile } from './fs.js';
import { extractVideoCover, probeVideo } from './media.js';

async function imageSource(file: FileRow, rootReal: string) {
  if (file.kind !== 'image') {
    throw new AppError(415, 'PREVIEW_UNAVAILABLE', '该文件不支持预览');
  }
  const source = await resolveFile(rootReal, file.relativePath);
  if (source.stat.size > 30 * 1024 * 1024) {
    throw new AppError(413, 'TOO_LARGE', '图片过大，无法预览');
  }
  return source;
}

export async function renderPreview(file: FileRow, rootReal: string): Promise<Buffer> {
  const source = await imageSource(file, rootReal);
  try {
    return await sharp(source.realPath, { limitInputPixels: 120_000_000 })
      .rotate()
      .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 88 })
      .toBuffer();
  } catch {
    throw new AppError(500, 'PREVIEW_FAILED', '预览生成失败');
  }
}

export async function renderClipboardImage(file: FileRow, rootReal: string): Promise<Buffer> {
  const source = await imageSource(file, rootReal);
  try {
    return await sharp(source.realPath, { limitInputPixels: 120_000_000 })
      .rotate()
      .jpeg({ quality: 92 })
      .toBuffer();
  } catch {
    throw new AppError(500, 'PREVIEW_FAILED', '图片处理失败');
  }
}

export function thumbnailPath(config: AppConfig, userId: string, fileId: string) {
  return path.join(config.cacheDir, 'thumbs', userId, `${fileId}.jpg`);
}

export async function ensureThumbnail(
  config: AppConfig,
  db: AppDb,
  file: FileRow,
  rootReal: string
) {
  if (file.kind !== 'image' && file.kind !== 'video') {
    throw new AppError(415, 'THUMBNAIL_UNAVAILABLE', '该文件不支持缩略图');
  }

  const target = thumbnailPath(config, file.userId, file.id);
  if (file.thumbStatus === 'ready') {
    try {
      await fs.access(target);
      return fs.readFile(target);
    } catch {
      // 缓存被清理后重新生成
    }
  }

  const source = await resolveFile(rootReal, file.relativePath);
  await fs.mkdir(path.dirname(target), { recursive: true });

  if (file.kind === 'video') {
    try {
      const meta = await probeVideo(source.realPath);
      await extractVideoCover(source.realPath, target, meta.durationMs);
      db.update(files)
        .set({
          thumbStatus: 'ready',
          width: meta.width,
          height: meta.height,
          durationMs: meta.durationMs
        })
        .where(eq(files.id, file.id))
        .run();
      return fs.readFile(target);
    } catch (error) {
      db.update(files).set({ thumbStatus: 'failed' }).where(eq(files.id, file.id)).run();
      if (error instanceof AppError) throw error;
      throw new AppError(500, 'THUMBNAIL_FAILED', '视频封面生成失败');
    }
  }

  const temp = path.join(path.dirname(target), `.${randomUUID()}.tmp`);

  try {
    const original = await sharp(source.realPath, { limitInputPixels: 100_000_000 }).metadata();
    const buffer = await sharp(source.realPath, { limitInputPixels: 100_000_000 })
      .rotate()
      .resize(480, 360, { fit: 'cover', position: 'centre' })
      .jpeg({ quality: 72 })
      .toBuffer();
    await fs.writeFile(temp, buffer);
    await fs.rename(temp, target);
    db.update(files)
      .set({
        thumbStatus: 'ready',
        width: original.width ?? null,
        height: original.height ?? null
      })
      .where(eq(files.id, file.id))
      .run();
    return buffer;
  } catch {
    await removeQuietly(temp);
    db.update(files).set({ thumbStatus: 'failed' }).where(eq(files.id, file.id)).run();
    throw new AppError(500, 'THUMBNAIL_FAILED', '缩略图生成失败');
  }
}
