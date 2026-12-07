import { randomUUID } from 'node:crypto';
import { and, count, desc, eq, inArray, isNull, like, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import { phraseFolders, phraseTagLinks, phraseTags, phrases } from '../db/schema.js';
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

const createSchema = z.object({
  title: z.string().trim().min(1).max(80),
  content: z.string().trim().min(1).max(5000),
  folder_id: z.string().max(64).nullable().optional(),
  tags: z.array(z.string().max(20)).max(10).optional(),
  is_favorite: z.boolean().optional()
});

const updateSchema = createSchema.partial();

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
  tags: string[]
) {
  return {
    id: row.id,
    title: row.title,
    content: row.content,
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

    return {
      total: Number(totalRow?.value ?? 0),
      phrases: rows.map((row) =>
        phraseDto(row, row.folderId ? (folderMap.get(row.folderId) ?? null) : null, tagMap.get(row.id) ?? [])
      )
    };
  });

  app.post('/phrases', { preHandler: authGuard() }, async (request, reply) => {
    const input = createSchema.parse(request.body);
    const ownerId = request.auth!.user.id;
    const title = toTaiwanText(input.title.trim());
    const content = toTaiwanText(input.content.trim());
    if (!title || !content) {
      throw new AppError(400, 'VALIDATION_ERROR', '标题和正文不能为空');
    }
    findFolder(db, ownerId, input.folder_id);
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
          content,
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
    return reply
      .status(201)
      .send(phraseDto(row, row.folderId ? (folderMap.get(row.folderId) ?? null) : null, tagMap.get(row.id) ?? []));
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
    const content = input.content === undefined ? row.content : toTaiwanText(input.content.trim());
    if (!title || !content) throw new AppError(400, 'VALIDATION_ERROR', '标题和正文不能为空');
    const tags = input.tags === undefined ? undefined : normalizeTags(input.tags);
    const now = new Date().toISOString();

    db.transaction((tx) => {
      tx.update(phrases)
        .set({
          title,
          content,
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
    return phraseDto(
      updated,
      updated.folderId ? (folderMap.get(updated.folderId) ?? null) : null,
      tagMap.get(updated.id) ?? []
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
