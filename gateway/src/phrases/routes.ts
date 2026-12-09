import { randomUUID } from 'node:crypto';
import { and, count, desc, eq, inArray, isNull, like, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import { files, phraseFolders, phraseTagLinks, phraseTags, phrases } from '../db/schema.js';
import type { FileRow, PhraseRow } from '../db/schema.js';
import type { AppDb } from '../db/types.js';
import { AppError } from '../errors.js';
import { createAuthGuard } from '../auth/guard.js';
import { normalizeTagName, toTaiwanText } from './convert.js';

const listSchema = z.object({
  q: z.string().max(100).optional(),
  folder_id: z.string().max(64).optional(),
  favorite: z.enum(['0', '1']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0)
});

const MAX_BLOCKS = 20;
const MAX_IMAGES = 9;
const MAX_TEXT_LENGTH = 5000;

const blockSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string().max(MAX_TEXT_LENGTH) }),
  z.object({ type: z.literal('image'), file_id: z.string().uuid() })
]);

const phraseInputSchema = z.object({
  title: z.string().trim().min(1).max(80),
  content: z.string().trim().max(MAX_TEXT_LENGTH).optional(),
  blocks: z.array(blockSchema).max(MAX_BLOCKS).optional(),
  folder_id: z.string().max(64).nullable().optional(),
  tags: z.array(z.string().max(20)).max(10).optional(),
  is_favorite: z.boolean().optional()
});

const createSchema = phraseInputSchema.refine(
  (value) => value.content !== undefined || value.blocks !== undefined,
  { message: 'content 或 blocks 至少提供一个' }
);

const updateSchema = phraseInputSchema.partial();

type PhraseBlockInput = z.infer<typeof blockSchema>;

type StoredPhraseBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; file_id: string; name: string };

type PhraseBlockDto =
  | { type: 'text'; text: string }
  | {
      type: 'image';
      file_id: string;
      name: string;
      version: string | null;
      thumb_status: FileRow['thumbStatus'];
      width: number | null;
      height: number | null;
      missing: boolean;
    };

const folderCreateSchema = z.object({
  name: z.string().trim().min(1).max(40),
  parent_id: z.string().max(64).nullable().optional()
});

const folderRenameSchema = z.object({
  name: z.string().trim().min(1).max(40)
});

const MAX_FOLDER_DEPTH = 6;

function folderParentCondition(parentId: string | null) {
  return parentId ? eq(phraseFolders.parentId, parentId) : isNull(phraseFolders.parentId);
}

function folderAncestors(db: AppDb, ownerId: string, parentId: string) {
  const rows = [];
  const seen = new Set<string>();
  let current: string | null = parentId;
  while (current) {
    if (seen.has(current)) {
      throw new AppError(400, 'VALIDATION_ERROR', '文件夹层级异常');
    }
    seen.add(current);
    const row = db
      .select()
      .from(phraseFolders)
      .where(and(eq(phraseFolders.id, current), eq(phraseFolders.ownerId, ownerId)))
      .get();
    if (!row) throw new AppError(400, 'VALIDATION_ERROR', '上级文件夹不存在');
    rows.push(row);
    current = row.parentId;
  }
  return rows;
}

function folderDto(row: typeof phraseFolders.$inferSelect, phraseCount = 0) {
  return {
    id: row.id,
    name: row.name,
    parent_id: row.parentId,
    sort: row.sort,
    phrase_count: phraseCount
  };
}

function phraseWhere(ownerId: string, input: z.infer<typeof listSchema>) {
  const conditions = [eq(phrases.ownerId, ownerId), isNull(phrases.deletedAt)];
  if (input.folder_id) conditions.push(eq(phrases.folderId, input.folder_id));
  if (input.favorite === '1') conditions.push(eq(phrases.isFavorite, true));
  if (input.q?.trim()) {
    const query = toTaiwanText(input.q.trim());
    conditions.push(or(like(phrases.title, `%${query}%`), like(phrases.content, `%${query}%`))!);
  }
  return and(...conditions);
}

function phraseDto(
  row: typeof phrases.$inferSelect,
  folderName: string | null,
  tags: string[],
  blocks: PhraseBlockDto[] | null
) {
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    blocks,
    folder_id: row.folderId,
    folder_name: folderName,
    tags,
    is_favorite: row.isFavorite,
    use_count: row.useCount,
    last_used_at: row.lastUsedAt,
    created_at: row.createdAt,
    updated_at: row.updatedAt
  };
}

function tagsForPhrases(db: AppDb, ownerId: string, ids: string[]) {
  if (ids.length === 0) return new Map<string, string[]>();
  const rows = db
    .select({ phraseId: phraseTagLinks.phraseId, name: phraseTags.name })
    .from(phraseTagLinks)
    .innerJoin(phraseTags, eq(phraseTagLinks.tagId, phraseTags.id))
    .where(and(eq(phraseTags.ownerId, ownerId), inArray(phraseTagLinks.phraseId, ids)))
    .all();
  const map = new Map<string, string[]>();
  for (const row of rows) {
    const list = map.get(row.phraseId) ?? [];
    list.push(row.name);
    map.set(row.phraseId, list);
  }
  return map;
}

function folderNames(db: AppDb, ownerId: string, ids: Array<string | null>) {
  const folderIds = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (folderIds.length === 0) return new Map<string, string>();
  const rows = db
    .select({ id: phraseFolders.id, name: phraseFolders.name })
    .from(phraseFolders)
    .where(and(eq(phraseFolders.ownerId, ownerId), inArray(phraseFolders.id, folderIds)))
    .all();
  return new Map(rows.map((row) => [row.id, row.name]));
}

function normalizeText(input: string): string {
  const text = toTaiwanText(input.trim());
  if (!text) throw new AppError(400, 'VALIDATION_ERROR', '标题和正文不能为空');
  if (text.length > MAX_TEXT_LENGTH) {
    throw new AppError(400, 'VALIDATION_ERROR', `正文最多 ${MAX_TEXT_LENGTH} 字`);
  }
  return text;
}

function resolveImageFiles(db: AppDb, ownerId: string, ids: string[]): Map<string, FileRow> {
  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length === 0) return new Map();
  const rows = db
    .select()
    .from(files)
    .where(and(eq(files.userId, ownerId), inArray(files.id, uniqueIds)))
    .all();
  const map = new Map(rows.map((row) => [row.id, row]));
  for (const id of uniqueIds) {
    const row = map.get(id);
    if (!row || row.deletedAt) {
      throw new AppError(400, 'IMAGE_NOT_FOUND', '配图不存在或已删除');
    }
    if (row.kind !== 'image') {
      throw new AppError(400, 'IMAGE_REQUIRED', '只能引用图片素材');
    }
  }
  return map;
}

/**
 * 把客户端提交的有序块转成落库结构。
 * content 是文字块的派生纯文本，供搜索/列表摘要/后台使用；有图片时才写 blocks_json。
 */
function normalizeBlocks(
  db: AppDb,
  ownerId: string,
  input: PhraseBlockInput[]
): { content: string; blocksJson: string | null } {
  if (input.length === 0) {
    throw new AppError(400, 'VALIDATION_ERROR', '话术内容不能为空');
  }

  const imageIds = input
    .filter((block) => block.type === 'image')
    .map((block) => block.file_id);
  if (imageIds.length > MAX_IMAGES) {
    throw new AppError(400, 'VALIDATION_ERROR', `每条话术最多 ${MAX_IMAGES} 张图片`);
  }
  const imageMap = resolveImageFiles(db, ownerId, imageIds);

  const blocks: StoredPhraseBlock[] = [];
  for (const block of input) {
    if (block.type === 'text') {
      const text = toTaiwanText(block.text.trim());
      if (!text) continue;
      if (text.length > MAX_TEXT_LENGTH) {
        throw new AppError(400, 'VALIDATION_ERROR', `正文最多 ${MAX_TEXT_LENGTH} 字`);
      }
      const last = blocks[blocks.length - 1];
      if (last?.type === 'text') {
        last.text = `${last.text}\n${text}`;
      } else {
        blocks.push({ type: 'text', text });
      }
      continue;
    }

    const file = imageMap.get(block.file_id)!;
    blocks.push({ type: 'image', file_id: file.id, name: file.name });
  }

  if (blocks.length === 0) {
    throw new AppError(400, 'VALIDATION_ERROR', '话术内容不能为空');
  }

  const content = blocks
    .filter((block): block is Extract<StoredPhraseBlock, { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('\n');
  if (content.length > MAX_TEXT_LENGTH) {
    throw new AppError(400, 'VALIDATION_ERROR', `正文最多 ${MAX_TEXT_LENGTH} 字`);
  }

  const hasImage = blocks.some((block) => block.type === 'image');
  return {
    content,
    blocksJson: hasImage ? JSON.stringify({ v: 1, blocks }) : null
  };
}

function parseStoredBlocks(row: Pick<PhraseRow, 'blocksJson'>): StoredPhraseBlock[] | null {
  if (!row.blocksJson) return null;
  try {
    const value = JSON.parse(row.blocksJson) as { v?: unknown; blocks?: unknown };
    if (value.v !== 1 || !Array.isArray(value.blocks)) return null;
    const blocks: StoredPhraseBlock[] = [];
    for (const raw of value.blocks) {
      if (!raw || typeof raw !== 'object') return null;
      const block = raw as {
        type?: unknown;
        text?: unknown;
        file_id?: unknown;
        name?: unknown;
      };
      if (block.type === 'text' && typeof block.text === 'string') {
        blocks.push({ type: 'text', text: block.text });
      } else if (block.type === 'image' && typeof block.file_id === 'string') {
        blocks.push({
          type: 'image',
          file_id: block.file_id,
          name: typeof block.name === 'string' ? block.name : ''
        });
      } else {
        return null;
      }
    }
    return blocks;
  } catch {
    return null;
  }
}

function blockFileMap(db: AppDb, ownerId: string, rows: Array<Pick<PhraseRow, 'blocksJson'>>) {
  const ids = new Set<string>();
  for (const row of rows) {
    for (const block of parseStoredBlocks(row) ?? []) {
      if (block.type === 'image') ids.add(block.file_id);
    }
  }
  if (ids.size === 0) return new Map<string, FileRow>();
  const fileRows = db
    .select()
    .from(files)
    .where(and(eq(files.userId, ownerId), inArray(files.id, [...ids])))
    .all();
  return new Map(fileRows.map((row) => [row.id, row]));
}

function blockDto(block: StoredPhraseBlock, fileMap: Map<string, FileRow>): PhraseBlockDto {
  if (block.type === 'text') return block;
  const file = fileMap.get(block.file_id);
  const missing = !file || Boolean(file.deletedAt);
  return {
    type: 'image',
    file_id: block.file_id,
    name: file?.name ?? (block.name || '图片'),
    version: file?.mtime ?? null,
    thumb_status: file?.thumbStatus ?? 'failed',
    width: file?.width ?? null,
    height: file?.height ?? null,
    missing
  };
}

function blocksForRow(
  row: Pick<PhraseRow, 'blocksJson'>,
  fileMap: Map<string, FileRow>
): PhraseBlockDto[] | null {
  const blocks = parseStoredBlocks(row);
  return blocks ? blocks.map((block) => blockDto(block, fileMap)) : null;
}

function normalizeTags(input: string[] | undefined) {
  if (!input) return [];
  const seen = new Set<string>();
  const result: Array<{ name: string; normalized: string }> = [];
  for (const raw of input) {
    const tag = normalizeTagName(raw);
    if (seen.has(tag.normalized)) continue;
    seen.add(tag.normalized);
    result.push(tag);
  }
  return result;
}

function findFolder(db: AppDb, ownerId: string, folderId: string | null | undefined) {
  if (!folderId) return null;
  const folder = db
    .select()
    .from(phraseFolders)
    .where(and(eq(phraseFolders.id, folderId), eq(phraseFolders.ownerId, ownerId)))
    .get();
  if (!folder) throw new AppError(400, 'VALIDATION_ERROR', '文件夹不存在');
  return folder;
}

function replaceTags(
  db: AppDb,
  ownerId: string,
  phraseId: string,
  tags: Array<{ name: string; normalized: string }>
) {
  db.delete(phraseTagLinks).where(eq(phraseTagLinks.phraseId, phraseId)).run();
  for (const tag of tags) {
    let row = db
      .select()
      .from(phraseTags)
      .where(and(eq(phraseTags.ownerId, ownerId), eq(phraseTags.normalizedName, tag.normalized)))
      .get();
    if (!row) {
      row = {
        id: randomUUID(),
        ownerId,
        name: tag.name,
        normalizedName: tag.normalized,
        createdAt: new Date().toISOString()
      };
      db.insert(phraseTags).values(row).run();
    }
    db.insert(phraseTagLinks).values({ phraseId, tagId: row.id }).run();
  }
}

export function registerPhraseRoutes(app: FastifyInstance, config: AppConfig, db: AppDb) {
  const authGuard = createAuthGuard(config, db);

  app.get('/phrases', { preHandler: authGuard() }, async (request) => {
    const input = listSchema.parse(request.query);
    const ownerId = request.auth!.user.id;
    const where = phraseWhere(ownerId, input);
    const rows = db
      .select()
      .from(phrases)
      .where(where)
      .orderBy(desc(phrases.isFavorite), desc(phrases.updatedAt))
      .limit(input.limit)
      .offset(input.offset)
      .all();
    const totalRow = db.select({ value: count() }).from(phrases).where(where).get();
    const ids = rows.map((row) => row.id);
    const tagMap = tagsForPhrases(db, ownerId, ids);
    const folderMap = folderNames(db, ownerId, rows.map((row) => row.folderId));
    const fileMap = blockFileMap(db, ownerId, rows);

    return {
      total: Number(totalRow?.value ?? 0),
      phrases: rows.map((row) =>
        phraseDto(
          row,
          row.folderId ? (folderMap.get(row.folderId) ?? null) : null,
          tagMap.get(row.id) ?? [],
          blocksForRow(row, fileMap)
        )
      )
    };
  });

  app.post('/phrases', { preHandler: authGuard() }, async (request, reply) => {
    const input = createSchema.parse(request.body);
    const ownerId = request.auth!.user.id;
    const title = toTaiwanText(input.title.trim());
    if (!title) {
      throw new AppError(400, 'VALIDATION_ERROR', '标题不能为空');
    }
    findFolder(db, ownerId, input.folder_id);
    const normalized =
      input.blocks !== undefined
        ? normalizeBlocks(db, ownerId, input.blocks)
        : { content: normalizeText(input.content ?? ''), blocksJson: null };
    const tags = normalizeTags(input.tags);
    const now = new Date().toISOString();
    const id = randomUUID();

    db.transaction((tx) => {
      tx.insert(phrases)
        .values({
          id,
          ownerId,
          folderId: input.folder_id ?? null,
          title,
          content: normalized.content,
          blocksJson: normalized.blocksJson,
          isFavorite: input.is_favorite ?? false,
          useCount: 0,
          lastUsedAt: null,
          createdAt: now,
          updatedAt: now,
          deletedAt: null
        })
        .run();
      replaceTags(tx as unknown as AppDb, ownerId, id, tags);
    });

    const row = db.select().from(phrases).where(eq(phrases.id, id)).get()!;
    const folderMap = folderNames(db, ownerId, [row.folderId]);
    const tagMap = tagsForPhrases(db, ownerId, [row.id]);
    const fileMap = blockFileMap(db, ownerId, [row]);
    return reply
      .status(201)
      .send(
        phraseDto(
          row,
          row.folderId ? (folderMap.get(row.folderId) ?? null) : null,
          tagMap.get(row.id) ?? [],
          blocksForRow(row, fileMap)
        )
      );
  });

  app.patch('/phrases/:id', { preHandler: authGuard() }, async (request) => {
    const params = z.object({ id: z.string().min(1).max(64) }).parse(request.params);
    const input = updateSchema.parse(request.body);
    const ownerId = request.auth!.user.id;
    const row = db
      .select()
      .from(phrases)
      .where(and(eq(phrases.id, params.id), eq(phrases.ownerId, ownerId), isNull(phrases.deletedAt)))
      .get();
    if (!row) throw new AppError(404, 'NOT_FOUND', '话术不存在');

    if (input.folder_id !== undefined) findFolder(db, ownerId, input.folder_id);
    const title = input.title === undefined ? row.title : toTaiwanText(input.title.trim());
    if (!title) throw new AppError(400, 'VALIDATION_ERROR', '标题不能为空');

    let content = row.content;
    let blocksJson = row.blocksJson;
    if (input.blocks !== undefined) {
      const normalized = normalizeBlocks(db, ownerId, input.blocks);
      content = normalized.content;
      blocksJson = normalized.blocksJson;
    } else if (input.content !== undefined) {
      // 老桌面端只认识 content；直接更新会清空配图，明确拒绝而不是静默丢数据。
      if (row.blocksJson) {
        throw new AppError(409, 'BLOCKS_REQUIRED', '该话术包含配图，请升级桌面端后再编辑');
      }
      content = normalizeText(input.content);
      blocksJson = null;
    }

    const tags = input.tags === undefined ? undefined : normalizeTags(input.tags);
    const now = new Date().toISOString();

    db.transaction((tx) => {
      tx.update(phrases)
        .set({
          title,
          content,
          blocksJson,
          folderId: input.folder_id === undefined ? row.folderId : input.folder_id,
          isFavorite: input.is_favorite === undefined ? row.isFavorite : input.is_favorite,
          updatedAt: now
        })
        .where(eq(phrases.id, row.id))
        .run();
      if (tags) replaceTags(tx as unknown as AppDb, ownerId, row.id, tags);
    });

    const updated = db.select().from(phrases).where(eq(phrases.id, row.id)).get()!;
    const folderMap = folderNames(db, ownerId, [updated.folderId]);
    const tagMap = tagsForPhrases(db, ownerId, [updated.id]);
    const fileMap = blockFileMap(db, ownerId, [updated]);
    return phraseDto(
      updated,
      updated.folderId ? (folderMap.get(updated.folderId) ?? null) : null,
      tagMap.get(updated.id) ?? [],
      blocksForRow(updated, fileMap)
    );
  });

  app.delete('/phrases/:id', { preHandler: authGuard() }, async (request, reply) => {
    const params = z.object({ id: z.string().min(1).max(64) }).parse(request.params);
    const ownerId = request.auth!.user.id;
    const row = db
      .select()
      .from(phrases)
      .where(and(eq(phrases.id, params.id), eq(phrases.ownerId, ownerId), isNull(phrases.deletedAt)))
      .get();
    if (!row) throw new AppError(404, 'NOT_FOUND', '话术不存在');
    db.update(phrases)
      .set({ deletedAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
      .where(eq(phrases.id, row.id))
      .run();
    return reply.status(204).send();
  });

  app.post('/phrases/:id/use', { preHandler: authGuard() }, async (request) => {
    const params = z.object({ id: z.string().min(1).max(64) }).parse(request.params);
    const ownerId = request.auth!.user.id;
    const row = db
      .select()
      .from(phrases)
      .where(and(eq(phrases.id, params.id), eq(phrases.ownerId, ownerId), isNull(phrases.deletedAt)))
      .get();
    if (!row) throw new AppError(404, 'NOT_FOUND', '话术不存在');
    const now = new Date().toISOString();
    db.update(phrases)
      .set({ useCount: sql`${phrases.useCount} + 1`, lastUsedAt: now })
      .where(eq(phrases.id, row.id))
      .run();
    const updated = db.select().from(phrases).where(eq(phrases.id, row.id)).get()!;
    return { use_count: updated.useCount, last_used_at: updated.lastUsedAt };
  });

  app.get('/phrase-folders', { preHandler: authGuard() }, async (request) => {
    const ownerId = request.auth!.user.id;
    const rows = db
      .select()
      .from(phraseFolders)
      .where(eq(phraseFolders.ownerId, ownerId))
      .orderBy(phraseFolders.sort, phraseFolders.name)
      .all();
    const counts = db
      .select({ folderId: phrases.folderId, value: count() })
      .from(phrases)
      .where(and(eq(phrases.ownerId, ownerId), isNull(phrases.deletedAt)))
      .groupBy(phrases.folderId)
      .all();
    const countMap = new Map(counts.map((row) => [row.folderId, Number(row.value)]));
    return {
      folders: rows.map((row) => folderDto(row, countMap.get(row.id) ?? 0))
    };
  });

  app.post('/phrase-folders', { preHandler: authGuard() }, async (request, reply) => {
    const input = folderCreateSchema.parse(request.body);
    const ownerId = request.auth!.user.id;
    const name = toTaiwanText(input.name.trim());
    const parentId = input.parent_id?.trim() || null;
    if (parentId) {
      const ancestors = folderAncestors(db, ownerId, parentId);
      if (ancestors.length >= MAX_FOLDER_DEPTH) {
        throw new AppError(400, 'VALIDATION_ERROR', `文件夹最多 ${MAX_FOLDER_DEPTH} 层`);
      }
    }
    const existing = db
      .select({ id: phraseFolders.id })
      .from(phraseFolders)
      .where(
        and(
          eq(phraseFolders.ownerId, ownerId),
          eq(phraseFolders.name, name),
          folderParentCondition(parentId)
        )
      )
      .get();
    if (existing) throw new AppError(409, 'CONFLICT', '文件夹已存在');
    const max = db
      .select({ value: sql<number>`coalesce(max(${phraseFolders.sort}), 0)` })
      .from(phraseFolders)
      .where(and(eq(phraseFolders.ownerId, ownerId), folderParentCondition(parentId)))
      .get();
    const row = {
      id: randomUUID(),
      ownerId,
      name,
      parentId,
      sort: Number(max?.value ?? 0) + 1,
      createdAt: new Date().toISOString()
    };
    db.insert(phraseFolders).values(row).run();
    return reply.status(201).send(folderDto(row));
  });

  app.patch('/phrase-folders/:id', { preHandler: authGuard() }, async (request) => {
    const params = z.object({ id: z.string().min(1).max(64) }).parse(request.params);
    const input = folderRenameSchema.parse(request.body);
    const ownerId = request.auth!.user.id;
    const row = db
      .select()
      .from(phraseFolders)
      .where(and(eq(phraseFolders.id, params.id), eq(phraseFolders.ownerId, ownerId)))
      .get();
    if (!row) throw new AppError(404, 'NOT_FOUND', '文件夹不存在');
    const name = toTaiwanText(input.name.trim());
    const conflict = db
      .select({ id: phraseFolders.id })
      .from(phraseFolders)
      .where(
        and(
          eq(phraseFolders.ownerId, ownerId),
          eq(phraseFolders.name, name),
          folderParentCondition(row.parentId)
        )
      )
      .get();
    if (conflict && conflict.id !== row.id) throw new AppError(409, 'CONFLICT', '文件夹已存在');
    db.update(phraseFolders).set({ name }).where(eq(phraseFolders.id, row.id)).run();
    return folderDto({ ...row, name });
  });

  app.delete('/phrase-folders/:id', { preHandler: authGuard() }, async (request, reply) => {
    const params = z.object({ id: z.string().min(1).max(64) }).parse(request.params);
    const ownerId = request.auth!.user.id;
    const row = db
      .select()
      .from(phraseFolders)
      .where(and(eq(phraseFolders.id, params.id), eq(phraseFolders.ownerId, ownerId)))
      .get();
    if (!row) throw new AppError(404, 'NOT_FOUND', '文件夹不存在');
    db.transaction((tx) => {
      // 删除父文件夹时把直接子文件夹提升为根，避免留下孤儿节点。
      tx.update(phraseFolders)
        .set({ parentId: null })
        .where(and(eq(phraseFolders.ownerId, ownerId), eq(phraseFolders.parentId, row.id)))
        .run();
      tx.delete(phraseFolders).where(eq(phraseFolders.id, row.id)).run();
    });
    return reply.status(204).send();
  });

  app.get('/phrase-tags', { preHandler: authGuard() }, async (request) => {
    const ownerId = request.auth!.user.id;
    const rows = db
      .select({ id: phraseTags.id, name: phraseTags.name })
      .from(phraseTags)
      .where(eq(phraseTags.ownerId, ownerId))
      .orderBy(phraseTags.name)
      .all();
    return { tags: rows };
  });
}
