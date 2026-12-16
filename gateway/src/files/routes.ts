import { createReadStream } from 'node:fs';
import { and, eq, isNull, like } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import { files, folders } from '../db/schema.js';
import type { AppDb } from '../db/types.js';
import { AppError } from '../errors.js';
import { createAuthGuard } from '../auth/guard.js';
import { indexDirectory, indexSubtree, MAX_RECURSIVE_ENTRIES, subtreeCondition } from './indexer.js';
import { parseRelativePath } from './paths.js';
import { resolveFile, userRootRealPath } from './fs.js';
import { ensureThumbnail, renderClipboardImage, renderPreview } from './thumbnails.js';
import { fileDto } from './dto.js';

const querySchema = z.object({
  path: z.string().optional(),
  q: z.string().max(100).optional(),
  recursive: z.enum(['0', '1']).optional()
});

// 原文件下载按扩展名给出 MIME，未知类型统一按二进制流，不做内容嗅探。
const downloadTypes: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
  bmp: 'image/bmp',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  m4v: 'video/x-m4v',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  md: 'text/markdown; charset=utf-8'
};

function downloadContentDisposition(name: string, id: string, ext: string) {
  // ASCII 兜底名只使用 ID 与白名单扩展名，原名通过 filename* 传递，避免响应头注入。
  const safeExt = /^[a-z0-9]{1,8}$/.test(ext) ? `.${ext}` : '';
  const fallback = `quicktalk-${id.slice(0, 8)}${safeExt}`;
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

type ByteRange = { start: number; end: number };

/**
 * 解析单区间 Range。视频预览依赖它做进度拖动。
 * 无法识别的写法（多区间、非 bytes 单位）按 RFC 忽略，回退整文件 200。
 */
function parseByteRange(header: string | undefined, size: number): ByteRange | 'invalid' | null {
  if (!header) return null;
  const match = header.trim().match(/^bytes=(\d*)-(\d*)$/);
  if (!match) return null;
  const rawStart = match[1] ?? '';
  const rawEnd = match[2] ?? '';
  if (!rawStart && !rawEnd) return 'invalid';

  if (!rawStart) {
    const suffix = Number(rawEnd);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return 'invalid';
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }

  const start = Number(rawStart);
  if (!Number.isSafeInteger(start) || start < 0 || start >= size) return 'invalid';
  const end = rawEnd ? Number(rawEnd) : size - 1;
  if (!Number.isSafeInteger(end) || end < start) return 'invalid';
  return { start, end: Math.min(end, size - 1) };
}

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
    const recursive = query.recursive === '1';

    let indexTruncated = false;
    if (recursive) {
      const indexed = await indexSubtree(config, db, request.auth!.user.id, relative);
      indexTruncated = indexed.truncated;
    } else {
      await indexDirectory(config, db, request.auth!.user.id, relative);
    }

    const folderConditions = [eq(folders.userId, request.auth!.user.id), isNull(folders.deletedAt)];
    const fileConditions = [eq(files.userId, request.auth!.user.id), isNull(files.deletedAt)];
    if (recursive) {
      // 根目录不限制前缀，直接包含整个用户目录；子目录只取该子树内的后代。
      if (relative) {
        folderConditions.push(subtreeCondition(folders.relativePath, relative));
        fileConditions.push(subtreeCondition(files.relativePath, relative));
      }
    } else {
      folderConditions.push(eq(folders.parentPath, relative));
      fileConditions.push(eq(files.parentPath, relative));
    }
    if (search) {
      folderConditions.push(like(folders.name, `%${search}%`));
      fileConditions.push(like(files.name, `%${search}%`));
    }

    const folderRows = db.select().from(folders).where(and(...folderConditions)).all();
    const fileRows = db.select().from(files).where(and(...fileConditions)).all();
    let folderItems = folderRows
      .map((row) => ({ name: row.name, path: row.relativePath }))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant'));
    let fileItems = fileRows
      .map(fileDto)
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant'));

    let truncated = indexTruncated;
    if (recursive) {
      // 文件夹优先，再按剩余额度截取文件，保证文件夹 + 文件总数不超过上限。
      const limitedFolders = folderItems.slice(0, MAX_RECURSIVE_ENTRIES);
      const limitedFiles = fileItems.slice(
        0,
        Math.max(0, MAX_RECURSIVE_ENTRIES - limitedFolders.length)
      );
      if (limitedFolders.length < folderItems.length || limitedFiles.length < fileItems.length) {
        truncated = true;
      }
      folderItems = limitedFolders;
      fileItems = limitedFiles;
    }

    return {
      path: relative,
      query: search,
      folders: folderItems,
      files: fileItems,
      truncated: recursive ? truncated : false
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

  // 桌面端拖拽需要真实原文件（保留格式、透明通道与动图），与剪贴板的 JPEG 转换链路分开。
  app.get('/files/:id/download', { preHandler: authGuard() }, async (request, reply) => {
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
    const source = await resolveFile(rootReal, file.relativePath);
    const size = source.stat.size;
    const range = parseByteRange(request.headers.range, size);

    if (range === 'invalid') {
      return reply
        .code(416)
        .header('content-range', `bytes */${size}`)
        .header('accept-ranges', 'bytes')
        .send();
    }

    const baseHeaders = {
      'cache-control': 'private, no-store',
      'content-type': downloadTypes[file.ext] ?? 'application/octet-stream',
      'content-disposition': downloadContentDisposition(file.name, file.id, file.ext),
      'accept-ranges': 'bytes'
    };

    if (range) {
      return reply
        .code(206)
        .headers({
          ...baseHeaders,
          'content-length': String(range.end - range.start + 1),
          'content-range': `bytes ${range.start}-${range.end}/${size}`
        })
        .send(createReadStream(source.realPath, { start: range.start, end: range.end }));
    }

    return reply
      .headers({ ...baseHeaders, 'content-length': String(size) })
      .send(createReadStream(source.realPath));
  });
}
