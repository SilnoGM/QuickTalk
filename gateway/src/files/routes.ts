import { promises as fs } from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import { userRoots } from '../db/schema.js';
import type { AppDb } from '../db/types.js';
import { AppError } from '../errors.js';
import { createAuthGuard } from '../auth/guard.js';
import { assertInsideRoot, parseRelativePath } from './paths.js';

const querySchema = z.object({
  path: z.string().optional()
});

type FileKind = 'image' | 'video' | 'document' | 'other';

const imageExts = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'bmp']);
const videoExts = new Set(['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi']);
const documentExts = new Set(['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'csv', 'md']);

function fileKind(ext: string): FileKind {
  if (imageExts.has(ext)) return 'image';
  if (videoExts.has(ext)) return 'video';
  if (documentExts.has(ext)) return 'document';
  return 'other';
}

async function userRootRealPath(config: AppConfig, db: AppDb, userId: string) {
  const root = db.select().from(userRoots).where(eq(userRoots.userId, userId)).get();
  if (!root) {
    throw new AppError(404, 'ROOT_NOT_FOUND', '尚未配置素材目录');
  }
  const usersRoot = path.resolve(config.nasUsersRoot);
  const usersRootReal = await fs.realpath(usersRoot).catch(() => {
    throw new AppError(500, 'NAS_UNAVAILABLE', '素材目录不可用');
  });
  const rootAbs = path.resolve(usersRootReal, parseRelativePath(root.relativePath));
  assertInsideRoot(usersRootReal, rootAbs);
  const rootReal = await fs.realpath(rootAbs).catch(() => {
    throw new AppError(404, 'ROOT_NOT_FOUND', '素材目录不存在');
  });
  assertInsideRoot(usersRootReal, rootReal);
  return rootReal;
}

async function resolveTarget(rootReal: string, input: string) {
  const relative = parseRelativePath(input);
  const target = path.resolve(rootReal, relative);
  assertInsideRoot(rootReal, target);
  const targetReal = await fs.realpath(target).catch(() => {
    throw new AppError(404, 'NOT_FOUND', '目录不存在');
  });
  assertInsideRoot(rootReal, targetReal);
  const stat = await fs.stat(targetReal).catch(() => {
    throw new AppError(404, 'NOT_FOUND', '目录不存在');
  });
  if (!stat.isDirectory()) {
    throw new AppError(400, 'NOT_A_DIRECTORY', '目标不是目录');
  }
  return { relative, realPath: targetReal };
}

async function readEntries(rootReal: string, relative: string, realPath: string) {
  const entries = await fs.readdir(realPath, { withFileTypes: true }).catch(() => {
    throw new AppError(500, 'NAS_UNAVAILABLE', '无法读取素材目录');
  });

  const folders: Array<{ name: string; path: string }> = [];
  const files: Array<{
    name: string;
    path: string;
    kind: FileKind;
    ext: string;
    size_bytes: number;
    mtime: string;
  }> = [];

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    if (folders.length + files.length >= 2000) break;

    const entryAbs = path.join(realPath, entry.name);
    const entryReal = await fs.realpath(entryAbs).catch(() => null);
    if (!entryReal) continue;
    const relativeToRoot = path.relative(rootReal, entryReal);
    if (relativeToRoot === '..' || relativeToRoot.startsWith(`..${path.sep}`) || path.isAbsolute(relativeToRoot)) continue;

    const stat = await fs.stat(entryReal).catch(() => null);
    if (!stat) continue;
    const entryPath = path.posix.join(relative, entry.name);

    if (stat.isDirectory()) {
      folders.push({ name: entry.name, path: entryPath });
    } else if (stat.isFile()) {
      const ext = path.extname(entry.name).slice(1).toLowerCase();
      files.push({
        name: entry.name,
        path: entryPath,
        kind: fileKind(ext),
        ext,
        size_bytes: stat.size,
        mtime: stat.mtime.toISOString()
      });
    }
  }

  folders.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant'));
  files.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant'));
  return { folders, files };
}

export function registerFileRoutes(app: FastifyInstance, config: AppConfig, db: AppDb) {
  const authGuard = createAuthGuard(config, db);

  app.get('/folders', { preHandler: authGuard() }, async (request) => {
    const query = querySchema.parse(request.query);
    const rootReal = await userRootRealPath(config, db, request.auth!.user.id);
    const target = await resolveTarget(rootReal, query.path ?? '');
    const { folders } = await readEntries(rootReal, target.relative, target.realPath);
    return { path: target.relative, folders };
  });

  app.get('/files', { preHandler: authGuard() }, async (request) => {
    const query = querySchema.parse(request.query);
    const rootReal = await userRootRealPath(config, db, request.auth!.user.id);
    const target = await resolveTarget(rootReal, query.path ?? '');
    const { folders, files } = await readEntries(rootReal, target.relative, target.realPath);
    return { path: target.relative, folders, files };
  });
}
