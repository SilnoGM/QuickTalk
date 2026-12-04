import path from 'node:path';
import { AppError } from '../errors.js';

export function parseRelativePath(input: unknown): string {
  if (typeof input !== 'string') {
    throw new AppError(400, 'PATH_INVALID', '路径不合法');
  }
  if (input.includes('\0') || input.includes('\\') || path.isAbsolute(input)) {
    throw new AppError(400, 'PATH_INVALID', '路径不合法');
  }
  const segments = input.split('/').filter((segment) => segment.length > 0);
  if (segments.some((segment) => segment === '.' || segment === '..')) {
    throw new AppError(400, 'PATH_INVALID', '路径不合法');
  }
  return segments.join('/');
}

export function assertInsideRoot(rootRealPath: string, targetRealPath: string): void {
  const relative = path.relative(rootRealPath, targetRealPath);
  if (relative === '') return;
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new AppError(400, 'PATH_INVALID', '路径超出用户目录');
  }
}
