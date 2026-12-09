import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { and, eq, isNull } from 'drizzle-orm';
import type { AppConfig } from '../config.js';
import { files, folders } from '../db/schema.js';
import type { AppDb } from '../db/types.js';
import { AppError } from '../errors.js';
import { assertInsideRoot } from './paths.js';
import { extensionOf, fileKind } from './kinds.js';
import { parentPathOf, resolveDirectory, userRootRealPath } from './fs.js';

const maxEntries = 2000;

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
  const seenFiles = new Set<string>();
  const seenFolders = new Set<string>();
  const fileRows: Array<{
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
  }> = [];
  const folderRows: Array<{
    id: string;
    userId: string;
    relativePath: string;
    parentPath: string;
    name: string;
    mtime: string;
    indexedAt: string;
    deletedAt: null;
  }> = [];

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    if (fileRows.length + folderRows.length >= maxEntries) {
      truncated = true;
      break;
    }

    const entryAbs = path.join(target.realPath, entry.name);
    const entryReal = await fs.realpath(entryAbs).catch(() => null);
    if (!entryReal) continue;
    const relativeToRoot = path.relative(rootReal, entryReal);
    if (relativeToRoot === '..' || relativeToRoot.startsWith(`..${path.sep}`) || path.isAbsolute(relativeToRoot)) {
      continue;
    }

    const stat = await fs.stat(entryReal).catch(() => null);
    if (!stat) continue;
    const relative = target.relative ? path.posix.join(target.relative, entry.name) : entry.name;

    if (stat.isDirectory()) {
      seenFolders.add(relative);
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
      seenFiles.add(relative);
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

    if (!truncated) {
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
  });

  return { files: fileRows.length, folders: folderRows.length };
}
