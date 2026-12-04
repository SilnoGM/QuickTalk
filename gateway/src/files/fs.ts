import { promises as fs } from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import type { AppConfig } from '../config.js';
import { userRoots } from '../db/schema.js';
import type { AppDb } from '../db/types.js';
import { AppError } from '../errors.js';
import { assertInsideRoot, parseRelativePath } from './paths.js';

export function parentPathOf(relativePath: string): string {
  const index = relativePath.lastIndexOf('/');
  return index === -1 ? '' : relativePath.slice(0, index);
}

export async function userRootRealPath(config: AppConfig, db: AppDb, userId: string) {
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

export async function resolveDirectory(rootReal: string, input: string) {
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
  return { relative, realPath: targetReal, stat };
}

export async function resolveFile(rootReal: string, relativeInput: string) {
  const relative = parseRelativePath(relativeInput);
  const target = path.resolve(rootReal, relative);
  assertInsideRoot(rootReal, target);
  const targetReal = await fs.realpath(target).catch(() => {
    throw new AppError(404, 'NOT_FOUND', '文件不存在');
  });
  assertInsideRoot(rootReal, targetReal);
  const stat = await fs.stat(targetReal).catch(() => {
    throw new AppError(404, 'NOT_FOUND', '文件不存在');
  });
  if (!stat.isFile()) {
    throw new AppError(400, 'NOT_A_FILE', '目标不是文件');
  }
  return { relative, realPath: targetReal, stat };
}

export async function ensureDirectory(directory: string) {
  await fs.mkdir(directory, { recursive: true });
}

export async function removeQuietly(file: string) {
  await fs.rm(file, { force: true }).catch(() => undefined);
}
