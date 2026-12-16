import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';
import type { AnySQLiteColumn } from 'drizzle-orm/sqlite-core';
import type { AppConfig } from '../config.js';
import { files, folders } from '../db/schema.js';
import type { AppDb } from '../db/types.js';
import { AppError } from '../errors.js';
import { assertInsideRoot } from './paths.js';
import { extensionOf, fileKind } from './kinds.js';
import { parentPathOf, resolveDirectory, userRootRealPath } from './fs.js';

const maxEntries = 2000;
// 递归「全部」视图单次返回/索引的总条目上限（文件夹 + 文件）。
export const MAX_RECURSIVE_ENTRIES = maxEntries;

type FileIndexRow = {
  id: string;
  userId: string;
  relativePath: string;
  parentPath: string;
  name: string;
  ext: string;
  kind: 'image' | 'video' | 'document' | 'other';
  sizeBytes: number;
  mtime: string;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  thumbStatus: 'pending' | 'ready' | 'failed';
  indexedAt: string;
  deletedAt: null;
};

type FolderIndexRow = {
  id: string;
  userId: string;
  relativePath: string;
  parentPath: string;
  name: string;
  mtime: string;
  indexedAt: string;
  deletedAt: null;
};

type DirTask = { relative: string; realPath: string };
type Transaction = Parameters<Parameters<AppDb['transaction']>[0]>[0];

// 子树前缀判断不使用 LIKE，避免文件夹名里的 % 和 _ 被当成通配符。
export function subtreeCondition(column: AnySQLiteColumn, relativePath: string): SQL {
  return sql`substr(${column}, 1, length(${relativePath}) + 1) = ${`${relativePath}/`}`;
}

function escapeRoot(rootReal: string, entryReal: string) {
  const relativeToRoot = path.relative(rootReal, entryReal);
  return (
    relativeToRoot === '..' ||
    relativeToRoot.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativeToRoot)
  );
}

function applyRows(
  tx: Transaction,
  now: string,
  fileRows: FileIndexRow[],
  folderRows: FolderIndexRow[],
  existingFiles: Array<typeof files.$inferSelect>,
  existingFolders: Array<typeof folders.$inferSelect>,
  reconcile: boolean
) {
  const seenFiles = new Set(fileRows.map((row) => row.relativePath));
  const seenFolders = new Set(folderRows.map((row) => row.relativePath));
  const fileByPath = new Map(existingFiles.map((row) => [row.relativePath, row]));
  const folderByPath = new Map(existingFolders.map((row) => [row.relativePath, row]));

  for (const row of fileRows) {
    const previous = fileByPath.get(row.relativePath);
    const changed =
      !previous || previous.sizeBytes !== row.sizeBytes || previous.mtime !== row.mtime;
    tx.insert(files)
      .values({
        ...row,
        id: previous?.id ?? row.id,
        thumbStatus: changed ? row.thumbStatus : (previous?.thumbStatus ?? row.thumbStatus),
        width: changed ? null : (previous?.width ?? null),
        height: changed ? null : (previous?.height ?? null),
        durationMs: changed ? null : (previous?.durationMs ?? null)
      })
      .onConflictDoUpdate({
        target: [files.userId, files.relativePath],
        set: {
          name: row.name,
          ext: row.ext,
          kind: row.kind,
          sizeBytes: row.sizeBytes,
          mtime: row.mtime,
          width: changed ? null : (previous?.width ?? null),
          height: changed ? null : (previous?.height ?? null),
          durationMs: changed ? null : (previous?.durationMs ?? null),
          thumbStatus: changed ? row.thumbStatus : (previous?.thumbStatus ?? row.thumbStatus),
          indexedAt: now,
          deletedAt: null
        }
      })
      .run();
  }

  for (const row of folderRows) {
    const previous = folderByPath.get(row.relativePath);
    tx.insert(folders)
      .values({ ...row, id: previous?.id ?? row.id })
      .onConflictDoUpdate({
        target: [folders.userId, folders.relativePath],
        set: { name: row.name, mtime: row.mtime, indexedAt: now, deletedAt: null }
      })
      .run();
  }

  if (!reconcile) return;
  for (const previous of existingFiles) {
    if (!seenFiles.has(previous.relativePath)) {
      tx.update(files).set({ deletedAt: now }).where(eq(files.id, previous.id)).run();
    }
  }
  for (const previous of existingFolders) {
    if (!seenFolders.has(previous.relativePath)) {
      tx.update(folders).set({ deletedAt: now }).where(eq(folders.id, previous.id)).run();
    }
  }
}

export async function indexDirectory(
  config: AppConfig,
  db: AppDb,
  userId: string,
  relativePath: string
) {
  const rootReal = await userRootRealPath(config, db, userId);
  const target = await resolveDirectory(rootReal, relativePath);
  const entries = await fs.readdir(target.realPath, { withFileTypes: true }).catch(() => {
    throw new AppError(500, 'NAS_UNAVAILABLE', '无法读取素材目录');
  });

  const now = new Date().toISOString();
  let truncated = false;
  const fileRows: FileIndexRow[] = [];
  const folderRows: FolderIndexRow[] = [];

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    if (fileRows.length + folderRows.length >= maxEntries) {
      truncated = true;
      break;
    }

    const entryAbs = path.join(target.realPath, entry.name);
    const entryReal = await fs.realpath(entryAbs).catch(() => null);
    if (!entryReal) continue;
    if (escapeRoot(rootReal, entryReal)) continue;

    const stat = await fs.stat(entryReal).catch(() => null);
    if (!stat) continue;
    const relative = target.relative ? path.posix.join(target.relative, entry.name) : entry.name;

    if (stat.isDirectory()) {
      folderRows.push({
        id: randomUUID(),
        userId,
        relativePath: relative,
        parentPath: parentPathOf(relative),
        name: entry.name,
        mtime: stat.mtime.toISOString(),
        indexedAt: now,
        deletedAt: null
      });
    } else if (stat.isFile()) {
      const ext = extensionOf(entry.name);
      const kind = fileKind(ext);
      fileRows.push({
        id: randomUUID(),
        userId,
        relativePath: relative,
        parentPath: parentPathOf(relative),
        name: entry.name,
        ext,
        kind,
        sizeBytes: stat.size,
        mtime: stat.mtime.toISOString(),
        width: null,
        height: null,
        durationMs: null,
        thumbStatus: kind === 'image' || kind === 'video' ? 'pending' : 'failed',
        indexedAt: now,
        deletedAt: null
      });
    }
  }

  db.transaction((tx) => {
    const existingFiles = tx
      .select()
      .from(files)
      .where(and(eq(files.userId, userId), eq(files.parentPath, target.relative), isNull(files.deletedAt)))
      .all();
    const existingFolders = tx
      .select()
      .from(folders)
      .where(and(eq(folders.userId, userId), eq(folders.parentPath, target.relative), isNull(folders.deletedAt)))
      .all();
    applyRows(tx, now, fileRows, folderRows, existingFiles, existingFolders, !truncated);
  });

  return { files: fileRows.length, folders: folderRows.length };
}

/**
 * 递归索引指定目录的整棵子树。
 * 采用广度优先遍历：用 realpath 去重防符号链接环路，总条目超过上限时提前停止并返回 truncated，
 * 此时不清理旧索引，避免把尚未扫描到的目录误判为已删除。
 */
export async function indexSubtree(
  config: AppConfig,
  db: AppDb,
  userId: string,
  relativePath: string
) {
  const rootReal = await userRootRealPath(config, db, userId);
  const start = await resolveDirectory(rootReal, relativePath);
  const now = new Date().toISOString();
  const fileRows: FileIndexRow[] = [];
  const folderRows: FolderIndexRow[] = [];
  const visitedReal = new Set<string>([start.realPath]);
  const queue: DirTask[] = [{ relative: start.relative, realPath: start.realPath }];
  let cursor = 0;
  let truncated = false;
  let complete = true;

  while (cursor < queue.length && !truncated) {
    const current = queue[cursor++]!;
    let entries;
    try {
      entries = await fs.readdir(current.realPath, { withFileTypes: true });
    } catch {
      if (current.relative === start.relative) {
        throw new AppError(500, 'NAS_UNAVAILABLE', '无法读取素材目录');
      }
      complete = false;
      continue;
    }

    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;

      const entryAbs = path.join(current.realPath, entry.name);
      const entryReal = await fs.realpath(entryAbs).catch(() => null);
      if (!entryReal) continue;
      if (escapeRoot(rootReal, entryReal)) continue;

      const stat = await fs.stat(entryReal).catch(() => null);
      if (!stat) continue;
      const isDirectory = stat.isDirectory();
      const isFile = stat.isFile();
      if (!isDirectory && !isFile) continue;

      if (fileRows.length + folderRows.length >= maxEntries) {
        truncated = true;
        break;
      }

      const relative = current.relative
        ? path.posix.join(current.relative, entry.name)
        : entry.name;

      if (isDirectory) {
        folderRows.push({
          id: randomUUID(),
          userId,
          relativePath: relative,
          parentPath: parentPathOf(relative),
          name: entry.name,
          mtime: stat.mtime.toISOString(),
          indexedAt: now,
          deletedAt: null
        });
        if (visitedReal.has(entryReal)) {
          // 指向已访问目录的别名（符号链接环路或重复链接）：不继续展开，
          // 也不据此清理未遍历的旧索引。
          complete = false;
        } else {
          visitedReal.add(entryReal);
          queue.push({ relative, realPath: entryReal });
        }
      } else {
        const ext = extensionOf(entry.name);
        const kind = fileKind(ext);
        fileRows.push({
          id: randomUUID(),
          userId,
          relativePath: relative,
          parentPath: parentPathOf(relative),
          name: entry.name,
          ext,
          kind,
          sizeBytes: stat.size,
          mtime: stat.mtime.toISOString(),
          width: null,
          height: null,
          durationMs: null,
          thumbStatus: kind === 'image' || kind === 'video' ? 'pending' : 'failed',
          indexedAt: now,
          deletedAt: null
        });
      }
    }
  }

  db.transaction((tx) => {
    const fileConditions = [eq(files.userId, userId), isNull(files.deletedAt)];
    const folderConditions = [eq(folders.userId, userId), isNull(folders.deletedAt)];
    if (start.relative) {
      fileConditions.push(subtreeCondition(files.relativePath, start.relative));
      folderConditions.push(subtreeCondition(folders.relativePath, start.relative));
    }
    const existingFiles = tx
      .select()
      .from(files)
      .where(and(...fileConditions))
      .all();
    const existingFolders = tx
      .select()
      .from(folders)
      .where(and(...folderConditions))
      .all();
    applyRows(
      tx,
      now,
      fileRows,
      folderRows,
      existingFiles,
      existingFolders,
      !truncated && complete
    );
  });

  return { files: fileRows.length, folders: folderRows.length, truncated };
}
