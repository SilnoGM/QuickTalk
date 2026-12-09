import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import { writeAudit } from '../audit.js';
import { files, userRoots } from '../db/schema.js';
import type { AppDb } from '../db/types.js';
import { AppError } from '../errors.js';
import { createAuthGuard } from '../auth/guard.js';
import { extensionOf, fileKind } from '../files/kinds.js';
import { assertInsideRoot } from '../files/paths.js';
import { parentPathOf, removeQuietly, userRootRealPath } from '../files/fs.js';
import { fileDto } from '../files/dto.js';
import { indexDirectory } from '../files/indexer.js';
import { toTaiwanText } from './convert.js';

const PHRASE_IMAGE_ROOT = '话术配图';
const MAX_PHRASE_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_FOLDER_NAME_LENGTH = 20;

const querySchema = z.object({
  hint: z.string().max(120).optional()
});

const windowsReserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * 配图目录名来自话术标题/正文节选：
 * - 转台湾繁体，保持和话术正文一致；
 * - 去掉路径分隔符、Windows 保留字符和首尾点/空格；
 * - 最多 20 个码点，避免 NAS 路径过长。
 */
function folderNameFromHint(hint: string | undefined): string {
  const raw = toTaiwanText((hint ?? '').trim());
  let name = Array.from(
    raw
      .replace(/[\u0000-\u001f\u007f\\/:*?"<>|]/g, '-')
      .replace(/\s+/g, ' ')
      .trim()
  )
    .slice(0, MAX_FOLDER_NAME_LENGTH)
    .join('')
    .replace(/^\.+/, '')
    .replace(/[.\s]+$/g, '')
    .trim();
  if (!name) name = '未命名话术';
  if (windowsReserved.test(name)) name = `话术-${name}`;
  return name;
}

function imageNameFromUpload(filename: string, ext: string): string {
  let base = filename;
  if (base.toLowerCase().endsWith(`.${ext}`)) {
    base = base.slice(0, -(ext.length + 1));
  }
  base = Array.from(
    base
      .replace(/[\u0000-\u001f\u007f\\/:*?"<>|]/g, '-')
      .replace(/\s+/g, ' ')
      .trim()
  )
    .slice(0, 80)
    .join('')
    .replace(/^\.+/, '')
    .replace(/[.\s]+$/g, '')
    .trim();
  if (!base) base = '图片';
  return `${base}.${ext}`;
}

function uniqueImageName(name: string, ext: string, index: number): string {
  if (index === 1) return name;
  const base = name.slice(0, Math.max(0, name.length - ext.length - 1)) || '图片';
  return `${base}-${index}.${ext}`;
}

async function moveIntoTarget(
  tempPath: string,
  directory: string,
  name: string,
  ext: string,
  rootReal: string
): Promise<{ name: string; target: string }> {
  for (let index = 1; index <= 100; index += 1) {
    const candidate = uniqueImageName(name, ext, index);
    const target = path.join(directory, candidate);
    assertInsideRoot(rootReal, target);
    try {
      await fs.link(tempPath, target);
      return { name: candidate, target };
    } catch (error) {
      if ((error as { code?: string }).code === 'EEXIST') continue;
      throw new AppError(500, 'UPLOAD_FAILED', '配图保存失败');
    }
  }
  throw new AppError(409, 'CONFLICT', '同名配图过多');
}

export function registerPhraseImageRoutes(app: FastifyInstance, config: AppConfig, db: AppDb) {
  const authGuard = createAuthGuard(config, db);

  app.post('/phrases/images', { preHandler: authGuard() }, async (request, reply) => {
    const query = querySchema.parse(request.query);
    const userId = request.auth!.user.id;
    const root = db.select().from(userRoots).where(eq(userRoots.userId, userId)).get();
    if (!root) {
      throw new AppError(404, 'ROOT_NOT_FOUND', '尚未配置素材目录');
    }
    const rootReal = await userRootRealPath(config, db, userId);

    let part;
    try {
      part = await request.file();
    } catch (error) {
      if ((error as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE') {
        throw new AppError(413, 'TOO_LARGE', '图片超过上传大小限制');
      }
      throw error;
    }
    if (!part) {
      throw new AppError(400, 'NO_FILE', '没有收到图片');
    }

    const ext = extensionOf(part.filename ?? '');
    if (fileKind(ext) !== 'image') {
      throw new AppError(415, 'UNSUPPORTED_TYPE', '只支持上传图片');
    }

    const folderName = folderNameFromHint(query.hint);
    const relativeDir = path.posix.join(PHRASE_IMAGE_ROOT, folderName);
    const directory = path.resolve(rootReal, relativeDir);
    assertInsideRoot(rootReal, directory);
    try {
      await fs.mkdir(directory, { recursive: true });
    } catch {
      throw new AppError(500, 'FOLDER_CREATE_FAILED', '配图目录创建失败');
    }
    const directoryReal = await fs.realpath(directory).catch(() => {
      throw new AppError(500, 'FOLDER_CREATE_FAILED', '配图目录不可用');
    });
    assertInsideRoot(rootReal, directoryReal);
    const directoryStat = await fs.stat(directoryReal).catch(() => null);
    if (!directoryStat?.isDirectory()) {
      throw new AppError(409, 'CONFLICT', '配图目录被同名文件占用');
    }

    const name = imageNameFromUpload(part.filename ?? '图片', ext);
    const temp = path.join(directoryReal, `.qt-upload-${randomUUID()}`);
    assertInsideRoot(rootReal, temp);
    const limit = Math.min(MAX_PHRASE_IMAGE_BYTES, config.maxUploadBytes);
    let size = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        size += chunk.length;
        if (size > limit) {
          callback(new Error('IMAGE_TOO_LARGE'));
          return;
        }
        callback(null, chunk);
      }
    });

    try {
      await pipeline(part.file, counter, createWriteStream(temp, { flags: 'wx' }));
    } catch (error) {
      await removeQuietly(temp);
      if (part.file.truncated || (error as Error).message === 'IMAGE_TOO_LARGE') {
        throw new AppError(413, 'TOO_LARGE', `单张图片不能超过 ${Math.floor(limit / 1024 / 1024)}MB`);
      }
      throw new AppError(400, 'UPLOAD_FAILED', '图片上传失败');
    }

    if (part.file.truncated) {
      await removeQuietly(temp);
      throw new AppError(413, 'TOO_LARGE', '图片超过上传大小限制');
    }
    if (size === 0) {
      await removeQuietly(temp);
      throw new AppError(400, 'EMPTY_FILE', '图片为空');
    }

    const used = db
      .select({ total: sql<number>`coalesce(sum(${files.sizeBytes}), 0)` })
      .from(files)
      .where(and(eq(files.userId, userId), isNull(files.deletedAt)))
      .get();
    if (Number(used?.total ?? 0) + size > root.quotaBytes) {
      await removeQuietly(temp);
      throw new AppError(413, 'QUOTA_EXCEEDED', '剩余空间不足');
    }

    let stored;
    try {
      stored = await moveIntoTarget(temp, directoryReal, name, ext, rootReal);
    } finally {
      await removeQuietly(temp);
    }

    const stat = await fs.stat(stored.target);
    const relative = path.posix.join(relativeDir, stored.name);
    const now = new Date().toISOString();
    const id = randomUUID();
    try {
      db.insert(files)
        .values({
          id,
          userId,
          relativePath: relative,
          parentPath: parentPathOf(relative),
          name: stored.name,
          ext,
          kind: 'image',
          sizeBytes: stat.size,
          mtime: stat.mtime.toISOString(),
          width: null,
          height: null,
          durationMs: null,
          thumbStatus: 'pending',
          indexedAt: now,
          deletedAt: null
        })
        .onConflictDoUpdate({
          target: [files.userId, files.relativePath],
          set: {
            name: stored.name,
            ext,
            kind: 'image',
            sizeBytes: stat.size,
            mtime: stat.mtime.toISOString(),
            width: null,
            height: null,
            durationMs: null,
            thumbStatus: 'pending',
            indexedAt: now,
            deletedAt: null
          }
        })
        .run();
    } catch (error) {
      await removeQuietly(stored.target);
      throw error;
    }

    const row = db
      .select()
      .from(files)
      .where(and(eq(files.userId, userId), eq(files.relativePath, relative)))
      .get();

    // 让“话术配图”和节选目录出现在素材树；索引失败不影响本次上传。
    await indexDirectory(config, db, userId, PHRASE_IMAGE_ROOT).catch(() => undefined);
    await indexDirectory(config, db, userId, relativeDir).catch(() => undefined);

    writeAudit(db, request, {
      actorId: userId,
      action: 'upload',
      targetType: 'file',
      targetId: row?.id ?? id,
      metadata: { name: stored.name, path: relative, size, phrase_image: true }
    });
    return reply.status(201).send(fileDto(row!));
  });
}
