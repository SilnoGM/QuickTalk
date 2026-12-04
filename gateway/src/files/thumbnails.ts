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

export function thumbnailPath(config: AppConfig, userId: string, fileId: string) {
  return path.join(config.cacheDir, 'thumbs', userId, `${fileId}.jpg`);
}

export async function ensureThumbnail(
  config: AppConfig,
  db: AppDb,
  file: FileRow,
  rootReal: string
) {
  if (file.kind !== 'image') {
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
