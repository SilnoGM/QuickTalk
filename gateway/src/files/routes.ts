import { and, eq, isNull, like } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import { files, folders } from '../db/schema.js';
import type { AppDb } from '../db/types.js';
import { AppError } from '../errors.js';
import { createAuthGuard } from '../auth/guard.js';
import { indexDirectory } from './indexer.js';
import { parseRelativePath } from './paths.js';
import { userRootRealPath } from './fs.js';
import { ensureThumbnail, renderClipboardImage, renderPreview } from './thumbnails.js';
import { fileDto } from './dto.js';

const querySchema = z.object({
  path: z.string().optional(),
  q: z.string().max(100).optional()
});

export function registerFileRoutes(app: FastifyInstance, config: AppConfig, db: AppDb) {
  const authGuard = createAuthGuard(config, db);

  app.get('/folders', { preHandler: authGuard() }, async (request) => {
    const query = querySchema.parse(request.query);
    const relative = parseRelativePath(query.path ?? '');
    await indexDirectory(config, db, request.auth!.user.id, relative);
    const rows = db
      .select()
      .from(folders)
      .where(
        and(
          eq(folders.userId, request.auth!.user.id),
          eq(folders.parentPath, relative),
          isNull(folders.deletedAt)
        )
      )
      .all();
    return {
      path: relative,
      folders: rows
        .map((row) => ({ name: row.name, path: row.relativePath }))
        .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant'))
    };
  });

  app.get('/files', { preHandler: authGuard() }, async (request) => {
    const query = querySchema.parse(request.query);
    const relative = parseRelativePath(query.path ?? '');
    const search = query.q?.trim() ?? '';
    await indexDirectory(config, db, request.auth!.user.id, relative);

    const folderConditions = [
      eq(folders.userId, request.auth!.user.id),
      eq(folders.parentPath, relative),
      isNull(folders.deletedAt)
    ];
    const fileConditions = [
      eq(files.userId, request.auth!.user.id),
      eq(files.parentPath, relative),
      isNull(files.deletedAt)
    ];
    if (search) {
      folderConditions.push(like(folders.name, `%${search}%`));
      fileConditions.push(like(files.name, `%${search}%`));
    }

    const folderRows = db.select().from(folders).where(and(...folderConditions)).all();
    const fileRows = db.select().from(files).where(and(...fileConditions)).all();

    return {
      path: relative,
      query: search,
      folders: folderRows
        .map((row) => ({ name: row.name, path: row.relativePath }))
        .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant')),
      files: fileRows
        .map(fileDto)
        .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant'))
    };
  });

  app.get('/files/:id/thumb', { preHandler: authGuard() }, async (request, reply) => {
    const params = z.object({ id: z.string().min(1).max(64) }).parse(request.params);
    const file = db
      .select()
      .from(files)
      .where(
        and(
          eq(files.id, params.id),
          eq(files.userId, request.auth!.user.id),
          isNull(files.deletedAt)
        )
      )
      .get();
    if (!file) {
      throw new AppError(404, 'NOT_FOUND', '文件不存在');
    }

    const rootReal = await userRootRealPath(config, db, request.auth!.user.id);
    const buffer = await ensureThumbnail(config, db, file, rootReal);
    return reply
      .header('cache-control', 'private, max-age=86400')
      .type('image/jpeg')
      .send(buffer);
  });

  app.get('/files/:id/preview', { preHandler: authGuard() }, async (request, reply) => {
    const params = z.object({ id: z.string().min(1).max(64) }).parse(request.params);
    const file = db
      .select()
      .from(files)
      .where(
        and(
          eq(files.id, params.id),
          eq(files.userId, request.auth!.user.id),
          isNull(files.deletedAt)
        )
      )
      .get();
    if (!file) {
      throw new AppError(404, 'NOT_FOUND', '文件不存在');
    }
    const rootReal = await userRootRealPath(config, db, request.auth!.user.id);
    const buffer = await renderPreview(file, rootReal);
    return reply.header('cache-control', 'private, max-age=3600').type('image/jpeg').send(buffer);
  });

  app.get('/files/:id/content', { preHandler: authGuard() }, async (request, reply) => {
    const params = z.object({ id: z.string().min(1).max(64) }).parse(request.params);
    const file = db
      .select()
      .from(files)
      .where(
        and(
          eq(files.id, params.id),
          eq(files.userId, request.auth!.user.id),
          isNull(files.deletedAt)
        )
      )
      .get();
    if (!file) {
      throw new AppError(404, 'NOT_FOUND', '文件不存在');
    }
    const rootReal = await userRootRealPath(config, db, request.auth!.user.id);
    const buffer = await renderClipboardImage(file, rootReal);
    return reply.header('cache-control', 'private, no-store').type('image/jpeg').send(buffer);
  });
}
