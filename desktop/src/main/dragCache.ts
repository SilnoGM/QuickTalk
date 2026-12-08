import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { app } from 'electron';

export type DragFileInput = {
  fileId: string;
  version: string;
  name: string;
  size?: number;
};

type ScannedEntry = {
  size: number;
  hasPayload: boolean;
  lastUsed: number;
};

// 拖拽缓存只存系统临时目录，容量与有效期都做了硬上限；
// 具体的清理策略见 runSweep()。
const CACHE_DIR_NAME = 'quicktalk-drag';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX_BYTES = 1024 * 1024 * 1024;
// 最近使用过的目录不参与淘汰，避免删掉刚拖出或正在被目标应用读取的文件。
const CACHE_PROTECT_MS = 10 * 60 * 1000;
const SWEEP_DEBOUNCE_MS = 5 * 60 * 1000;
const SWEEP_INTERVAL_MS = 30 * 60 * 1000;
export const MAX_DRAG_BYTES = 500 * 1024 * 1024;

let cacheRoot: string | null = null;
let sweepTimer: NodeJS.Timeout | null = null;
let sweepInterval: NodeJS.Timeout | null = null;
let sweepTask: Promise<void> | null = null;
const inFlight = new Map<string, Promise<string>>();
const pinnedUntil = new Map<string, number>();

function cacheDir() {
  if (!cacheRoot) cacheRoot = path.join(app.getPath('temp'), CACHE_DIR_NAME);
  return cacheRoot;
}

function versionTag(version: string) {
  return createHash('sha256').update(version).digest('hex').slice(0, 10);
}

function sanitizeFileName(name: string, fileId: string) {
  // 只保留 basename，并去掉路径分隔符、控制字符等；原名来自用户上传，不能直接进路径。
  const base = path
    .basename(name)
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_')
    .trim();
  const clipped = base.slice(0, 120);
  if (clipped && clipped !== '.' && clipped !== '..') return clipped;
  return `file-${fileId.slice(0, 8)}`;
}

function insideCacheRoot(target: string) {
  const relative = path.relative(cacheDir(), target);
  return relative.length > 0 && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/**
 * 判断路径是否落在拖拽缓存里：拖出后的临时文件不能再被“拖入上传”回去。
 * 传入的路径来自拖放事件，只做绝对路径比较，不做文件读取。
 */
export function isDragCachePath(filePath: string) {
  if (!path.isAbsolute(filePath)) return false;
  const root = path.resolve(cacheDir());
  const target = path.resolve(filePath);
  return target === root || target.startsWith(root + path.sep);
}

function entryDirectory(input: DragFileInput) {
  return path.join(cacheDir(), `${input.fileId}-${versionTag(input.version)}`);
}

function isProtected(directory: string, lastUsed: number, now: number) {
  if (now - lastUsed <= CACHE_PROTECT_MS) return true;
  const pinned = pinnedUntil.get(directory) ?? 0;
  if (pinned > now) return true;
  pinnedUntil.delete(directory);
  return false;
}

async function touch(directory: string) {
  const now = new Date();
  await fs.utimes(directory, now, now).catch(() => undefined);
}

async function removeEntry(directory: string) {
  // 只允许删除缓存根目录内的两层结构，避免误删其他临时文件。
  if (!insideCacheRoot(directory)) return;
  await fs.rm(directory, { recursive: true, force: true }).catch(() => undefined);
  pinnedUntil.delete(directory);
}

async function scanEntry(directory: string): Promise<ScannedEntry> {
  // 先记录目录 mtime：删除 .part 会刷新目录 mtime，晚读会把过期条目误判成刚用过。
  const dirStat = await fs.stat(directory).catch(() => null);
  const names = await fs.readdir(directory).catch(() => [] as string[]);
  let size = 0;
  let hasPayload = false;
  let lastUsed = 0;
  for (const name of names) {
    const full = path.join(directory, name);
    if (!insideCacheRoot(full)) continue;
    if (name.startsWith('.part-')) {
      // 上次进程中断留下的半截文件，巡检时顺手清掉。
      await fs.rm(full, { force: true }).catch(() => undefined);
      continue;
    }
    const stat = await fs.stat(full).catch(() => null);
    if (!stat?.isFile()) continue;
    size += stat.size;
    hasPayload = true;
    lastUsed = Math.max(lastUsed, stat.mtimeMs);
  }
  if (dirStat) lastUsed = Math.max(lastUsed, dirStat.mtimeMs);
  return { size, hasPayload, lastUsed: lastUsed || Date.now() };
}

async function runSweep() {
  const root = cacheDir();
  const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
  const now = Date.now();
  const survivors: Array<{ directory: string; size: number; lastUsed: number }> = [];
  let total = 0;

  for (const entry of entries) {
    const full = path.join(root, entry.name);
    if (!insideCacheRoot(full)) continue;
    if (!entry.isDirectory()) {
      if (entry.name.startsWith('.part-')) {
        await fs.rm(full, { force: true }).catch(() => undefined);
      }
      continue;
    }
    const scanned = await scanEntry(full);
    if (!scanned.hasPayload) {
      await removeEntry(full);
      continue;
    }
    if (now - scanned.lastUsed > CACHE_TTL_MS && !isProtected(full, scanned.lastUsed, now)) {
      await removeEntry(full);
      continue;
    }
    survivors.push({ directory: full, size: scanned.size, lastUsed: scanned.lastUsed });
    total += scanned.size;
  }

  if (total <= CACHE_MAX_BYTES) return;
  survivors.sort((a, b) => a.lastUsed - b.lastUsed);
  for (const item of survivors) {
    if (total <= CACHE_MAX_BYTES) break;
    if (isProtected(item.directory, item.lastUsed, now)) continue;
    await removeEntry(item.directory);
    total -= item.size;
  }
}

function sweep(): Promise<void> {
  if (sweepTask) return sweepTask;
  sweepTask = runSweep().finally(() => {
    sweepTask = null;
  });
  return sweepTask;
}

export function scheduleSweep() {
  if (sweepTimer) return;
  sweepTimer = setTimeout(() => {
    sweepTimer = null;
    void sweep();
  }, SWEEP_DEBOUNCE_MS);
  sweepTimer.unref();
}

export function startDragCache() {
  // 启动巡检会清掉上次中断留下的 .part 与过期缓存，不阻塞建窗。
  void sweep();
  if (sweepInterval) return;
  sweepInterval = setInterval(() => void sweep(), SWEEP_INTERVAL_MS);
  sweepInterval.unref();
}

export function stopDragCache() {
  if (sweepTimer) {
    clearTimeout(sweepTimer);
    sweepTimer = null;
  }
  if (sweepInterval) {
    clearInterval(sweepInterval);
    sweepInterval = null;
  }
}

export function pinDragFile(targetPath: string) {
  const directory = path.dirname(targetPath);
  if (!insideCacheRoot(directory)) return;
  pinnedUntil.set(directory, Date.now() + CACHE_PROTECT_MS);
}

async function prepare(
  input: DragFileInput,
  download: (targetPath: string) => Promise<void>
): Promise<string> {
  const directory = entryDirectory(input);
  if (!insideCacheRoot(directory)) throw new Error('缓存路径不合法');
  const target = path.join(directory, sanitizeFileName(input.name, input.fileId));
  if (!insideCacheRoot(target)) throw new Error('缓存路径不合法');

  await fs.mkdir(directory, { recursive: true });
  const existing = await fs.stat(target).catch(() => null);
  const expected = typeof input.size === 'number' && input.size > 0 ? input.size : 0;
  if (existing?.isFile() && existing.size > 0 && (!expected || existing.size === expected)) {
    await touch(directory);
    return target;
  }
  if (existing) await fs.rm(target, { force: true }).catch(() => undefined);

  const part = path.join(directory, `.part-${randomUUID()}`);
  try {
    await download(part);
    const stat = await fs.stat(part).catch(() => null);
    if (!stat?.isFile() || stat.size === 0) throw new Error('下载内容为空');
    // 下载完成后再原子改名，缓存里不会出现半截文件。
    await fs.rename(part, target);
  } catch (error) {
    await fs.rm(part, { force: true }).catch(() => undefined);
    throw error;
  }
  await touch(directory);
  scheduleSweep();
  return target;
}

export async function ensureDragFile(
  input: DragFileInput,
  download: (targetPath: string) => Promise<void>
): Promise<string> {
  const key = `${input.fileId}@${versionTag(input.version)}`;
  const pending = inFlight.get(key);
  if (pending) return pending;
  const task = prepare(input, download).finally(() => {
    inFlight.delete(key);
  });
  inFlight.set(key, task);
  return task;
}
