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
import { extensionOf, fileKind, isSupportedUpload } from './kinds.js';
import { parentPathOf, removeQuietly, resolveDirectory, resolveFile, userRootRealPath } from './fs.js';
import { assertInsideRoot, parseRelativePath } from './paths.js';
import { fileDto } from './dto.js';
import { thumbnailPath } from './thumbnails.js';
import { safeEntryName } from './naming.js';

const uploadQuerySchema = z.object({
  path: z.string().optional()
});

const moveSchema = z
  .object({
    name: z.string().optional(),
    path: z.string().optional()
  })
  .refine((value) => value.name !== undefined || value.path !== undefined, {
    message: 'name 或 path 至少提供一个'
  });

function currentUsage(db: AppDb, userId: string): number {
  const row = db
    .select({ total: sql<number>`coalesce(sum(${files.sizeBytes}), 0)` })
    .from(files)
    .where(and(eq(files.userId, userId), isNull(files.deletedAt)))
    .get();
  return Number(row?.total ?? 0);
}

export function registerFileActionRoutes(app: FastifyInstance, config: AppConfig, db: AppDb) {
  const authGuard = createAuthGuard(config, db);

  app.get('/files/usage', { preHandler: authGuard() }, async (request) => {
    const userId = request.auth!.user.id;
    const root = db.select().from(userRoots).where(eq(userRoots.userId, userId)).get();
    if (!root) {
      throw new AppError(404, 'ROOT_NOT_FOUND', '尚未配置素材目录');
    }
    const used = currentUsage(db, userId);
    return {
      quota_bytes: root.quotaBytes,
      used_bytes: used,
      remaining_bytes: Math.max(0, root.quotaBytes - used)
    };
  });

  app.post('/files/upload', { preHandler: authGuard() }, async (request, reply) => {
    const query = uploadQuerySchema.parse(request.query);
    const userId = request.auth!.user.id;
    const root = db.select().from(userRoots).where(eq(userRoots.userId, userId)).get();
    if (!root) {
      throw new AppError(404, 'ROOT_NOT_FOUND', '尚未配置素材目录');
    }
    const rootReal = await userRootRealPath(config, db, userId);
    const targetDir = await resolveDirectory(rootReal, query.path ?? '');

    let part;
    try {
      part = await request.file();
    } catch (error) {
      if ((error as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE') {
        throw new AppError(413, 'TOO_LARGE', '文件超过上传大小限制');
      }
      throw error;
    }
    if (!part) {
      throw new AppError(400, 'NO_FILE', '没有收到文件');
    }

    const name = safeEntryName(part.filename);
    const ext = extensionOf(name);
    if (!isSupportedUpload(ext)) {
      throw new AppError(415, 'UNSUPPORTED_TYPE', '不支持的文件类型');
    }

    const targetPath = path.join(targetDir.realPath, name);
    assertInsideRoot(rootReal, targetPath);
    if (await fs.access(targetPath).then(() => true).catch(() => false)) {
      throw new AppError(409, 'CONFLICT', '同名文件已存在');
    }

    const temp = path.join(targetDir.realPath, `.qt-upload-${randomUUID()}`);
    let size = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        size += chunk.length;
        if (size > config.maxUploadBytes) {
          callback(new Error('UPLOAD_TOO_LARGE'));
          return;
        }
        callback(null, chunk);
      }
    });

    try {
      await pipeline(part.file, counter, createWriteStream(temp, { flags: 'wx' }));
    } catch (error) {
      await removeQuietly(temp);
      if (part.file.truncated || (error as Error).message === 'UPLOAD_TOO_LARGE') {
        throw new AppError(413, 'TOO_LARGE', '文件超过上传大小限制');
      }
      throw new AppError(400, 'UPLOAD_FAILED', '文件上传失败');
    }

    if (part.file.truncated) {
      await removeQuietly(temp);
      throw new AppError(413, 'TOO_LARGE', '文件超过上传大小限制');
    }
    if (size === 0) {
      await removeQuietly(temp);
      throw new AppError(400, 'EMPTY_FILE', '文件为空');
    }
    if (currentUsage(db, userId) + size > root.quotaBytes) {
      await removeQuietly(temp);
      throw new AppError(413, 'QUOTA_EXCEEDED', '剩余空间不足');
    }

    try {
      await fs.link(temp, targetPath);
    } catch (error) {
      await removeQuietly(temp);
      if ((error as { code?: string }).code === 'EEXIST') {
        throw new AppError(409, 'CONFLICT', '同名文件已存在');
      }
      throw new AppError(500, 'UPLOAD_FAILED', '文件保存失败');
    }
    await removeQuietly(temp);

    const stat = await fs.stat(targetPath);
    const relative = targetDir.relative ? path.posix.join(targetDir.relative, name) : name;
    const now = new Date().toISOString();
    const kind = fileKind(ext);
    const id = randomUUID();
    try {
      db.insert(files)
        .values({
          id,
          userId,
          relativePath: relative,
          parentPath: parentPathOf(relative),
          name,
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
        })
        .onConflictDoUpdate({
          target: [files.userId, files.relativePath],
          set: {
            name,
            ext,
            kind,
            sizeBytes: stat.size,
            mtime: stat.mtime.toISOString(),
            thumbStatus: kind === 'image' || kind === 'video' ? 'pending' : 'failed',
            indexedAt: now,
            deletedAt: null
          }
        })
        .run();
    } catch (error) {
      await removeQuietly(targetPath);
      throw error;
    }

    const row = db
      .select()
      .from(files)
      .where(and(eq(files.userId, userId), eq(files.relativePath, relative)))
      .get();
    writeAudit(db, request, {
      actorId: userId,
      action: 'upload',
      targetType: 'file',
      targetId: row?.id ?? id,
      metadata: { name, path: relative, size }
    });
    return reply.status(201).send(fileDto(row!));
  });

  app.post('/files/:id/use', { preHandler: authGuard() }, async (request) => {
    const params = z.object({ id: z.string().min(1).max(64) }).parse(request.params);
    const userId = request.auth!.user.id;
    const updated = db
      .update(files)
      .set({
        useCount: sql`${files.useCount} + 1`,
        lastUsedAt: new Date().toISOString()
      })
      .where(and(eq(files.id, params.id), eq(files.userId, userId), isNull(files.deletedAt)))
      .run();
    if (updated.changes === 0) {
      throw new AppError(404, 'NOT_FOUND', '文件不存在');
    }
    const row = db
      .select()
      .from(files)
      .where(and(eq(files.id, params.id), eq(files.userId, userId), isNull(files.deletedAt)))
      .get();
    return fileDto(row!);
  });

  app.delete('/files/:id', { preHandler: authGuard() }, async (request, reply) => {
    const params = z.object({ id: z.string().min(1).max(64) }).parse(request.params);
    const userId = request.auth!.user.id;
    const row = db
      .select()
      .from(files)
      .where(and(eq(files.id, params.id), eq(files.userId, userId), isNull(files.deletedAt)))
      .get();
    if (!row) {
      throw new AppError(404, 'NOT_FOUND', '文件不存在');
    }

    const rootReal = await userRootRealPath(config, db, userId);
    const source = await resolveFile(rootReal, row.relativePath);
    const trashDir = path.join(rootReal, '.quicktalk-trash');
    await fs.mkdir(trashDir, { recursive: true });
    const trashPath = path.join(trashDir, `${row.id}-${row.name}`);
    assertInsideRoot(rootReal, trashPath);

    try {
      await fs.rename(source.realPath, trashPath);
    } catch {
      throw new AppError(404, 'NOT_FOUND', '文件不存在');
    }

    try {
      db.update(files)
        .set({ deletedAt: new Date().toISOString(), thumbStatus: 'failed' })
        .where(eq(files.id, row.id))
        .run();
    } catch (error) {
      await fs.rename(trashPath, source.realPath).catch(() => undefined);
      throw error;
    }

    await removeQuietly(thumbnailPath(config, userId, row.id));
    writeAudit(db, request, {
      actorId: userId,
      action: 'delete',
      targetType: 'file',
      targetId: row.id,
      metadata: { name: row.name, path: row.relativePath }
    });
    return reply.status(204).send();
  });

  app.patch('/files/:id', { preHandler: authGuard() }, async (request) => {
    const params = z.object({ id: z.string().min(1).max(64) }).parse(request.params);
    const input = moveSchema.parse(request.body);
    const userId = request.auth!.user.id;
    const row = db
      .select()
      .from(files)
      .where(and(eq(files.id, params.id), eq(files.userId, userId), isNull(files.deletedAt)))
      .get();
    if (!row) {
      throw new AppError(404, 'NOT_FOUND', '文件不存在');
    }

    const targetDirInput = input.path === undefined ? row.parentPath : parseRelativePath(input.path);
    const name = input.name === undefined ? row.name : safeEntryName(input.name);
    const ext = extensionOf(name);
    // 重命名只允许改主文件名；扩展名保持不变，避免误改格式或触发重新类型识别。
    if (ext !== row.ext) {
      throw new AppError(400, 'EXTENSION_LOCKED', '只能修改文件名，不能修改扩展名');
    }

    const rootReal = await userRootRealPath(config, db, userId);
    const source = await resolveFile(rootReal, row.relativePath);
    const targetDir = await resolveDirectory(rootReal, targetDirInput);
    const targetPath = path.join(targetDir.realPath, name);
    assertInsideRoot(rootReal, targetPath);

    const targetRelative = targetDir.relative ? path.posix.join(targetDir.relative, name) : name;
    if (targetRelative === row.relativePath) {
      return fileDto(row);
    }
    const pathConflict = db
      .select({ id: files.id })
      .from(files)
      .where(and(eq(files.userId, userId), eq(files.relativePath, targetRelative)))
      .get();
    if (pathConflict && pathConflict.id !== row.id) {
      throw new AppError(409, 'CONFLICT', '目标位置已存在同名文件');
    }
    if (await fs.access(targetPath).then(() => true).catch(() => false)) {
      throw new AppError(409, 'CONFLICT', '目标位置已存在同名文件');
    }

    try {
      await fs.rename(source.realPath, targetPath);
    } catch {
      throw new AppError(500, 'MOVE_FAILED', '文件移动失败');
    }

    const stat = await fs.stat(targetPath);
    const kind = fileKind(ext);
    // 扩展名已锁定，kind 正常情况下不会变；保留防御分支，避免索引不一致时沿用旧封面/尺寸。
    const kindChanged = kind !== row.kind;
    const keepsThumbnail = kind === 'image' || kind === 'video';
    try {
      db.update(files)
        .set({
          relativePath: targetRelative,
          parentPath: parentPathOf(targetRelative),
          name,
          ext,
          kind,
          mtime: stat.mtime.toISOString(),
          thumbStatus: keepsThumbnail ? (kindChanged ? 'pending' : row.thumbStatus) : 'failed',
          width: keepsThumbnail && !kindChanged ? row.width : null,
          height: keepsThumbnail && !kindChanged ? row.height : null,
          durationMs: keepsThumbnail && !kindChanged ? row.durationMs : null,
          indexedAt: new Date().toISOString()
        })
        .where(eq(files.id, row.id))
        .run();
    } catch (error) {
      await fs.rename(targetPath, source.realPath).catch(() => undefined);
      throw error;
    }

    if (!keepsThumbnail || kindChanged) {
      await removeQuietly(thumbnailPath(config, userId, row.id));
    }
    writeAudit(db, request, {
      actorId: userId,
      action: 'move',
      targetType: 'file',
      targetId: row.id,
      metadata: { from: row.relativePath, to: targetRelative }
    });

    const updated = db.select().from(files).where(eq(files.id, row.id)).get();
    return fileDto(updated!);
  });
}
