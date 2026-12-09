import { randomUUID, X509Certificate } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { and, count, desc, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import { writeAudit } from '../audit.js';
import { appSettings, auditLogs, devices, files, phraseTagLinks, phraseTags, phrases, refreshTokens, userRoots, users } from '../db/schema.js';
import type { AppDb } from '../db/types.js';
import { AppError } from '../errors.js';
import { createAdminGuard } from './guard.js';
import { hashPassword } from '../auth/password.js';
import { assertInsideRoot, parseRelativePath } from '../files/paths.js';
import { APP_VERSION } from '../version.js';

const listUsersSchema = z.object({
  q: z.string().max(100).optional(),
  status: z.enum(['active', 'disabled']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0)
});

const createUserSchema = z.object({
  username: z.string().trim().min(3).max(32).regex(/^[a-zA-Z0-9_]+$/, '用户名只允许英文、数字、下划线'),
  display_name: z.string().trim().min(1).max(40),
  root_path: z.string().trim().min(1).max(256),
  quota_gb: z.coerce.number().int().min(1).max(1024).default(10),
  status: z.enum(['active', 'disabled']).default('active')
});

const updateUserSchema = z.object({
  display_name: z.string().trim().min(1).max(40).optional(),
  status: z.enum(['active', 'disabled']).optional()
});

const quotaSchema = z.object({ quota_gb: z.coerce.number().int().min(1).max(1024) });
const rootSchema = z.object({ path: z.string().trim().min(1).max(256) });

const auditSchema = z.object({
  action: z.string().max(64).optional(),
  actor_id: z.string().max(64).optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0)
});

const treeSchema = z.object({ path: z.string().max(256).optional() });

const settingsSchema = z.object({
  audit_retention_days: z.union([z.literal(90), z.literal(180), z.literal(365), z.literal(0)]).optional(),
  update_channel: z.enum(['stable', 'beta']).optional()
});

async function normalizeRootPath(config: AppConfig, input: string) {
  const raw = input.trim().replace(/^users\/?/, '');
  const relative = parseRelativePath(raw);
  if (!relative) throw new AppError(400, 'PATH_INVALID', '根目录不能是 users 根');
  const usersRoot = await fs.realpath(path.resolve(config.nasUsersRoot)).catch(() => {
    throw new AppError(500, 'NAS_UNAVAILABLE', '素材目录不可用');
  });
  const target = path.resolve(usersRoot, relative);
  assertInsideRoot(usersRoot, target);
  const real = await fs.realpath(target).catch(() => {
    throw new AppError(400, 'ROOT_NOT_FOUND', 'NAS 目录不存在');
  });
  assertInsideRoot(usersRoot, real);
  const stat = await fs.stat(real).catch(() => null);
  if (!stat?.isDirectory()) {
    throw new AppError(400, 'PATH_INVALID', '根目录必须是文件夹');
  }
  return relative;
}

function countValue(row: { value: number } | undefined) {
  return Number(row?.value ?? 0);
}

function imageCountFromBlocks(blocksJson: string | null) {
  if (!blocksJson) return 0;
  try {
    const parsed = JSON.parse(blocksJson) as { blocks?: Array<{ type?: string }> };
    return Array.isArray(parsed.blocks)
      ? parsed.blocks.filter((block) => block.type === 'image').length
      : 0;
  } catch {
    return 0;
  }
}

function userMetrics(db: AppDb, userId: string) {
  const root = db.select().from(userRoots).where(eq(userRoots.userId, userId)).get();
  const activeDevices = countValue(
    db
      .select({ value: count() })
      .from(devices)
      .where(and(eq(devices.userId, userId), isNull(devices.revokedAt)))
      .get()
  );
  const usage = countValue(
    db
      .select({ value: sql<number>`coalesce(sum(${files.sizeBytes}), 0)` })
      .from(files)
      .where(and(eq(files.userId, userId), isNull(files.deletedAt)))
      .get()
  );
  const lastSeen = db
    .select({ value: sql<string | null>`max(${devices.lastSeenAt})` })
    .from(devices)
    .where(and(eq(devices.userId, userId), isNull(devices.revokedAt)))
    .get()?.value;
  return {
    root,
    activeDevices,
    usage,
    lastSeen: lastSeen ?? null
  };
}

function userDto(row: typeof users.$inferSelect, metrics: ReturnType<typeof userMetrics>) {
  return {
    id: row.id,
    username: row.username,
    display_name: row.displayName,
    status: row.status,
    must_change_password: row.mustChangePassword,
    created_at: row.createdAt,
    root_path: metrics.root ? `users/${metrics.root.relativePath}` : null,
    relative_path: metrics.root?.relativePath ?? null,
    quota_bytes: metrics.root?.quotaBytes ?? null,
    used_bytes: metrics.usage,
    device_count: metrics.activeDevices,
    last_seen_at: metrics.lastSeen
  };
}

async function loadUser(db: AppDb, id: string) {
  const row = db
    .select()
    .from(users)
    .where(and(eq(users.id, id), eq(users.role, 'user')))
    .get();
  if (!row) throw new AppError(404, 'NOT_FOUND', '用户不存在');
  return row;
}

function revokeAllSessions(db: AppDb, userId: string) {
  const now = new Date().toISOString();
  db.update(users)
    .set({ tokenVersion: sql`${users.tokenVersion} + 1`, updatedAt: now })
    .where(eq(users.id, userId))
    .run();
  db.update(refreshTokens)
    .set({ revokedAt: now, revokeReason: 'password_changed' })
    .where(and(eq(refreshTokens.userId, userId), isNull(refreshTokens.revokedAt)))
    .run();
}

function listUsersForAdmin(db: AppDb, input: z.infer<typeof listUsersSchema>) {
  let rows = db.select().from(users).where(eq(users.role, 'user')).orderBy(users.createdAt).all();
  if (input.status) rows = rows.filter((row) => row.status === input.status);
  const withMetrics = rows.map((row) => ({ row, metrics: userMetrics(db, row.id) }));
  const query = input.q?.trim().toLowerCase();
  const filtered = query
    ? withMetrics.filter(({ row, metrics }) => {
        const haystack = [row.username, row.displayName, metrics.root?.relativePath ?? ''].join(' ').toLowerCase();
        return haystack.includes(query);
      })
    : withMetrics;
  return { total: filtered.length, rows: filtered };
}

function csvCell(value: unknown) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export function registerAdminRoutes(app: FastifyInstance, config: AppConfig, db: AppDb) {
  const adminGuard = createAdminGuard(config, db);

  app.get('/admin/users', { preHandler: adminGuard() }, async (request) => {
    const input = listUsersSchema.parse(request.query);
    const result = listUsersForAdmin(db, input);
    return {
      total: result.total,
      users: result.rows
        .slice(input.offset, input.offset + input.limit)
        .map(({ row, metrics }) => userDto(row, metrics))
    };
  });

  app.get('/admin/users/export', { preHandler: adminGuard() }, async (request, reply) => {
    const input = listUsersSchema.parse(request.query);
    const result = listUsersForAdmin(db, input);
    const lines = [
      ['用户名', '显示名', '状态', '根目录', '设备数', '已用', '配额', '最近活跃'].map(csvCell).join(','),
      ...result.rows.map(({ row, metrics }) =>
        [
          row.username,
          row.displayName,
          row.status,
          metrics.root?.relativePath ?? '',
          metrics.activeDevices,
          metrics.usage,
          metrics.root?.quotaBytes ?? '',
          metrics.lastSeen ?? ''
        ]
          .map(csvCell)
          .join(',')
      )
    ];
    writeAudit(db, request, {
      actorId: request.auth!.user.id,
      action: 'admin_users_export',
      targetType: 'user',
      metadata: { count: result.rows.length }
    });
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', 'attachment; filename="quicktalk-users.csv"')
      .send(`\uFEFF${lines.join('\r\n')}`);
  });

  app.post('/admin/users/bulk', { preHandler: adminGuard() }, async (request) => {
    const input = z
      .object({
        action: z.enum(['disable', 'enable', 'reset_password', 'unbind_devices', 'quota']),
        user_ids: z.array(z.string().min(1).max(64)).min(1).max(200),
        quota_gb: z.coerce.number().int().min(1).max(1024).optional()
      })
      .parse(request.body);
    if (input.action === 'reset_password' && !config.initialPassword) {
      throw new AppError(500, 'INITIAL_PASSWORD_NOT_CONFIGURED', '网关未配置初始密码');
    }
    if (input.action === 'quota' && input.quota_gb === undefined) {
      throw new AppError(400, 'VALIDATION_ERROR', '缺少配额');
    }

    const success: string[] = [];
    const failed: Array<{ id: string; code: string; message: string }> = [];
    for (const id of [...new Set(input.user_ids)]) {
      try {
        const row = await loadUser(db, id);
        if (input.action === 'disable' || input.action === 'enable') {
          db.update(users)
            .set({ status: input.action === 'disable' ? 'disabled' : 'active', updatedAt: new Date().toISOString() })
            .where(eq(users.id, row.id))
            .run();
          if (input.action === 'disable' && row.status !== 'disabled') revokeAllSessions(db, row.id);
        } else if (input.action === 'reset_password') {
          const passwordHash = await hashPassword(config.initialPassword!);
          db.update(users)
            .set({ passwordHash, mustChangePassword: true, updatedAt: new Date().toISOString() })
            .where(eq(users.id, row.id))
            .run();
          revokeAllSessions(db, row.id);
        } else if (input.action === 'unbind_devices') {
          const now = new Date().toISOString();
          db.update(devices).set({ revokedAt: now }).where(and(eq(devices.userId, row.id), isNull(devices.revokedAt))).run();
          db.update(refreshTokens)
            .set({ revokedAt: now, revokeReason: 'device_revoked' })
            .where(and(eq(refreshTokens.userId, row.id), isNull(refreshTokens.revokedAt)))
            .run();
        } else {
          const root = db.select().from(userRoots).where(eq(userRoots.userId, row.id)).get();
          if (!root) throw new AppError(404, 'ROOT_NOT_FOUND', '用户尚未配置根目录');
          db.update(userRoots)
            .set({ quotaBytes: input.quota_gb! * 1024 * 1024 * 1024, updatedAt: new Date().toISOString() })
            .where(eq(userRoots.id, root.id))
            .run();
        }
        success.push(row.id);
      } catch (error) {
        failed.push({
          id,
          code: error instanceof AppError ? error.code : 'INTERNAL',
          message: error instanceof Error ? error.message : '操作失败'
        });
      }
    }
    writeAudit(db, request, {
      actorId: request.auth!.user.id,
      action: 'admin_bulk',
      targetType: 'user',
      metadata: { action: input.action, success: success.length, failed: failed.length }
    });
    return { success, failed };
  });

  app.post('/admin/users', { preHandler: adminGuard() }, async (request, reply) => {
    const input = createUserSchema.parse(request.body);
    if (!config.initialPassword) {
      throw new AppError(500, 'INITIAL_PASSWORD_NOT_CONFIGURED', '网关未配置初始密码');
    }
    const username = input.username.trim();
    const exists = db.select({ id: users.id }).from(users).where(eq(users.username, username)).get();
    if (exists) throw new AppError(409, 'CONFLICT', '用户名已存在');
    const relative = await normalizeRootPath(config, input.root_path);
    const rootExists = db.select({ id: userRoots.id }).from(userRoots).where(eq(userRoots.relativePath, relative)).get();
    if (rootExists) throw new AppError(409, 'PATH_IN_USE', '目录已被其他用户映射');

    const id = randomUUID();
    const now = new Date().toISOString();
    const passwordHash = await hashPassword(config.initialPassword);
    db.transaction((tx) => {
      tx.insert(users)
        .values({
          id,
          username,
          displayName: input.display_name.trim(),
          passwordHash,
          role: 'user',
          status: input.status,
          mustChangePassword: true,
          tokenVersion: 0,
          createdAt: now,
          updatedAt: now
        })
        .run();
      tx.insert(userRoots)
        .values({
          id: randomUUID(),
          userId: id,
          relativePath: relative,
          quotaBytes: input.quota_gb * 1024 * 1024 * 1024,
          createdAt: now,
          updatedAt: now
        })
        .run();
    });

    writeAudit(db, request, {
      actorId: request.auth!.user.id,
      action: 'admin_user_create',
      targetType: 'user',
      targetId: id,
      metadata: { username, root: relative, quota_gb: input.quota_gb }
    });
    const row = db.select().from(users).where(eq(users.id, id)).get()!;
    return reply.status(201).send(userDto(row, userMetrics(db, id)));
  });

  app.patch('/admin/users/:id', { preHandler: adminGuard() }, async (request) => {
    const params = z.object({ id: z.string().min(1).max(64) }).parse(request.params);
    const input = updateUserSchema.parse(request.body);
    const row = await loadUser(db, params.id);
    const now = new Date().toISOString();
    db.update(users)
      .set({
        displayName: input.display_name?.trim() ?? row.displayName,
        status: input.status ?? row.status,
        updatedAt: now
      })
      .where(eq(users.id, row.id))
      .run();
    if (input.status === 'disabled' && row.status !== 'disabled') {
      revokeAllSessions(db, row.id);
    }
    writeAudit(db, request, {
      actorId: request.auth!.user.id,
      action: 'admin_user_update',
      targetType: 'user',
      targetId: row.id,
      metadata: { display_name: input.display_name, status: input.status }
    });
    const updated = db.select().from(users).where(eq(users.id, row.id)).get()!;
    return userDto(updated, userMetrics(db, row.id));
  });

  app.post('/admin/users/:id/password-reset', { preHandler: adminGuard() }, async (request, reply) => {
    const params = z.object({ id: z.string().min(1).max(64) }).parse(request.params);
    if (!config.initialPassword) {
      throw new AppError(500, 'INITIAL_PASSWORD_NOT_CONFIGURED', '网关未配置初始密码');
    }
    const row = await loadUser(db, params.id);
    const passwordHash = await hashPassword(config.initialPassword);
    db.update(users)
      .set({ passwordHash, mustChangePassword: true, updatedAt: new Date().toISOString() })
      .where(eq(users.id, row.id))
      .run();
    revokeAllSessions(db, row.id);
    writeAudit(db, request, {
      actorId: request.auth!.user.id,
      action: 'admin_password_reset',
      targetType: 'user',
      targetId: row.id,
      metadata: { username: row.username }
    });
    return reply.status(204).send();
  });

  app.patch('/admin/users/:id/quota', { preHandler: adminGuard() }, async (request) => {
    const params = z.object({ id: z.string().min(1).max(64) }).parse(request.params);
    const input = quotaSchema.parse(request.body);
    const row = await loadUser(db, params.id);
    const root = db.select().from(userRoots).where(eq(userRoots.userId, row.id)).get();
    if (!root) throw new AppError(404, 'ROOT_NOT_FOUND', '用户尚未配置根目录');
    db.update(userRoots)
      .set({ quotaBytes: input.quota_gb * 1024 * 1024 * 1024, updatedAt: new Date().toISOString() })
      .where(eq(userRoots.id, root.id))
      .run();
    writeAudit(db, request, {
      actorId: request.auth!.user.id,
      action: 'admin_quota_update',
      targetType: 'user',
      targetId: row.id,
      metadata: { quota_gb: input.quota_gb }
    });
    return userDto(row, userMetrics(db, row.id));
  });

  app.get('/admin/users/:id/root', { preHandler: adminGuard() }, async (request) => {
    const params = z.object({ id: z.string().min(1).max(64) }).parse(request.params);
    const row = await loadUser(db, params.id);
    const root = db.select().from(userRoots).where(eq(userRoots.userId, row.id)).get();
    return root
      ? { path: `users/${root.relativePath}`, relative_path: root.relativePath, quota_bytes: root.quotaBytes }
      : null;
  });

  app.patch('/admin/users/:id/root', { preHandler: adminGuard() }, async (request) => {
    const params = z.object({ id: z.string().min(1).max(64) }).parse(request.params);
    const input = rootSchema.parse(request.body);
    const row = await loadUser(db, params.id);
    const relative = await normalizeRootPath(config, input.path);
    const conflict = db.select().from(userRoots).where(eq(userRoots.relativePath, relative)).get();
    if (conflict && conflict.userId !== row.id) {
      throw new AppError(409, 'PATH_IN_USE', '目录已被其他用户映射');
    }
    const root = db.select().from(userRoots).where(eq(userRoots.userId, row.id)).get();
    if (root) {
      db.update(userRoots)
        .set({ relativePath: relative, updatedAt: new Date().toISOString() })
        .where(eq(userRoots.id, root.id))
        .run();
    } else {
      const now = new Date().toISOString();
      db.insert(userRoots)
        .values({
          id: randomUUID(),
          userId: row.id,
          relativePath: relative,
          quotaBytes: 10 * 1024 * 1024 * 1024,
          createdAt: now,
          updatedAt: now
        })
        .run();
    }
    writeAudit(db, request, {
      actorId: request.auth!.user.id,
      action: 'admin_root_update',
      targetType: 'user',
      targetId: row.id,
      metadata: { from: root?.relativePath, to: relative }
    });
    return { path: `users/${relative}`, relative_path: relative };
  });

  app.get('/admin/users/:id/devices', { preHandler: adminGuard() }, async (request) => {
    const params = z.object({ id: z.string().min(1).max(64) }).parse(request.params);
    const row = await loadUser(db, params.id);
    const rows = db.select().from(devices).where(eq(devices.userId, row.id)).orderBy(desc(devices.lastSeenAt)).all();
    return {
      devices: rows.map((device) => ({
        id: device.id,
        name: device.name,
        platform: device.platform,
        last_seen_at: device.lastSeenAt,
        created_at: device.createdAt,
        revoked_at: device.revokedAt
      }))
    };
  });

  app.delete('/admin/users/:id/devices/:deviceId', { preHandler: adminGuard() }, async (request, reply) => {
    const params = z.object({ id: z.string().min(1).max(64), deviceId: z.string().min(1).max(64) }).parse(request.params);
    const row = await loadUser(db, params.id);
    const device = db
      .select()
      .from(devices)
      .where(and(eq(devices.id, params.deviceId), eq(devices.userId, row.id)))
      .get();
    if (!device) throw new AppError(404, 'NOT_FOUND', '设备不存在');
    const now = new Date().toISOString();
    db.transaction((tx) => {
      tx.update(devices).set({ revokedAt: now }).where(eq(devices.id, device.id)).run();
      tx.update(refreshTokens)
        .set({ revokedAt: now, revokeReason: 'device_revoked' })
        .where(and(eq(refreshTokens.deviceId, device.id), isNull(refreshTokens.revokedAt)))
        .run();
    });
    writeAudit(db, request, {
      actorId: request.auth!.user.id,
      action: 'admin_device_revoke',
      targetType: 'device',
      targetId: device.id,
      metadata: { user_id: row.id }
    });
    return reply.status(204).send();
  });

  app.get('/admin/users/:id/phrases', { preHandler: adminGuard() }, async (request) => {
    const params = z.object({ id: z.string().min(1).max(64) }).parse(request.params);
    const row = await loadUser(db, params.id);
    const rows = db
      .select()
      .from(phrases)
      .where(and(eq(phrases.ownerId, row.id), isNull(phrases.deletedAt)))
      .orderBy(desc(phrases.updatedAt))
      .all();
    const ids = rows.map((item) => item.id);
    const tags = ids.length
      ? db
          .select({ phraseId: phraseTagLinks.phraseId, name: phraseTags.name })
          .from(phraseTagLinks)
          .innerJoin(phraseTags, eq(phraseTagLinks.tagId, phraseTags.id))
          .where(and(eq(phraseTags.ownerId, row.id), inArray(phraseTagLinks.phraseId, ids)))
          .all()
      : [];
    const tagMap = new Map<string, string[]>();
    for (const tag of tags) {
      const list = tagMap.get(tag.phraseId) ?? [];
      list.push(tag.name);
      tagMap.set(tag.phraseId, list);
    }
    writeAudit(db, request, {
      actorId: request.auth!.user.id,
      action: 'admin_view_phrases',
      targetType: 'user',
      targetId: row.id
    });
    return {
      phrases: rows.map((item) => ({
        id: item.id,
        title: item.title,
        content: item.content,
        image_count: imageCountFromBlocks(item.blocksJson),
        tags: tagMap.get(item.id) ?? [],
        use_count: item.useCount,
        updated_at: item.updatedAt
      }))
    };
  });

  app.get('/admin/dashboard', { preHandler: adminGuard() }, async () => {
    const userRows = db.select().from(users).where(eq(users.role, 'user')).all();
    const metrics = userRows.map((row) => ({ row, value: userMetrics(db, row.id) }));
    const activeUsers = userRows.filter((row) => row.status === 'active').length;
    const activeDevices = metrics.reduce((sum, item) => sum + item.value.activeDevices, 0);
    const used = metrics.reduce((sum, item) => sum + item.value.usage, 0);
    const quota = metrics.reduce((sum, item) => sum + (item.value.root?.quotaBytes ?? 0), 0);
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const alerts = metrics
      .map(({ row, value }) => {
        if (value.root && value.usage > value.root.quotaBytes) return { type: 'quota', user: row.displayName };
        if (value.activeDevices >= 2) return { type: 'device', user: row.displayName };
        if (!value.lastSeen || value.lastSeen < sevenDaysAgo) return { type: 'inactive', user: row.displayName };
        return null;
      })
      .filter((item): item is { type: string; user: string } => Boolean(item));
    const recent = db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(4).all();
    return {
      users: { total: userRows.length, active: activeUsers },
      devices: { active: activeDevices },
      capacity: { used, quota },
      alerts: alerts.length,
      alert_items: alerts.slice(0, 4),
      recent_audit: recent.map((item) => ({
        id: item.id,
        actor_id: item.actorId,
        action: item.action,
        target_type: item.targetType,
        target_id: item.targetId,
        created_at: item.createdAt
      }))
    };
  });

  app.get('/admin/audit', { preHandler: adminGuard() }, async (request) => {
    const input = auditSchema.parse(request.query);
    const conditions: Array<ReturnType<typeof eq> | ReturnType<typeof gte> | ReturnType<typeof lte>> = [];
    if (input.action) conditions.push(eq(auditLogs.action, input.action));
    if (input.actor_id) conditions.push(eq(auditLogs.actorId, input.actor_id));
    if (input.from) conditions.push(gte(auditLogs.createdAt, input.from));
    if (input.to) conditions.push(lte(auditLogs.createdAt, input.to));
    const where = conditions.length ? and(...conditions) : undefined;
    const rows = db
      .select()
      .from(auditLogs)
      .where(where)
      .orderBy(desc(auditLogs.createdAt))
      .limit(input.limit)
      .offset(input.offset)
      .all();
    const total = countValue(db.select({ value: count() }).from(auditLogs).where(where).get());
    return {
      total,
      logs: rows.map((row) => ({
        id: row.id,
        actor_id: row.actorId,
        action: row.action,
        target_type: row.targetType,
        target_id: row.targetId,
        metadata: JSON.parse(row.metadataJson),
        created_at: row.createdAt
      }))
    };
  });

  app.get('/admin/audit/export', { preHandler: adminGuard() }, async (request, reply) => {
    const input = auditSchema.parse(request.query);
    const conditions = [];
    if (input.action) conditions.push(eq(auditLogs.action, input.action));
    if (input.actor_id) conditions.push(eq(auditLogs.actorId, input.actor_id));
    if (input.from) conditions.push(gte(auditLogs.createdAt, input.from));
    if (input.to) conditions.push(lte(auditLogs.createdAt, input.to));
    const where = conditions.length ? and(...conditions) : undefined;
    const rows = db
      .select()
      .from(auditLogs)
      .where(where)
      .orderBy(desc(auditLogs.createdAt))
      .limit(10000)
      .all();
    const actorIds = [...new Set(rows.map((row) => row.actorId).filter((id): id is string => Boolean(id)))];
    const actorRows = actorIds.length
      ? db.select({ id: users.id, username: users.username, displayName: users.displayName }).from(users).where(inArray(users.id, actorIds)).all()
      : [];
    const actorMap = new Map(actorRows.map((row) => [row.id, row]));
    const lines = [
      ['时间', '操作人', '动作', '对象类型', '对象 ID', 'metadata'].map(csvCell).join(','),
      ...rows.map((row) => {
        const actor = row.actorId ? actorMap.get(row.actorId) : null;
        return [
          row.createdAt,
          actor ? `${actor.displayName} (@${actor.username})` : (row.actorId ?? ''),
          row.action,
          row.targetType,
          row.targetId ?? '',
          row.metadataJson
        ].map(csvCell).join(',');
      })
    ];
    writeAudit(db, request, {
      actorId: request.auth!.user.id,
      action: 'admin_audit_export',
      targetType: 'audit',
      metadata: { count: rows.length }
    });
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', 'attachment; filename="quicktalk-audit.csv"')
      .send(`\uFEFF${lines.join('\r\n')}`);
  });

  app.get('/admin/admins', { preHandler: adminGuard() }, async () => {
    return {
      admins: db
        .select({
          id: users.id,
          username: users.username,
          display_name: users.displayName,
          status: users.status,
          last_login_at: users.updatedAt
        })
        .from(users)
        .where(eq(users.role, 'admin'))
        .all()
    };
  });

  app.get('/admin/nas/tree', { preHandler: adminGuard() }, async (request) => {
    const input = treeSchema.parse(request.query);
    const usersRoot = await fs.realpath(path.resolve(config.nasUsersRoot)).catch(() => {
      throw new AppError(500, 'NAS_UNAVAILABLE', '素材目录不可用');
    });
    const raw = (input.path ?? 'users').replace(/^users\/?/, '');
    const relative = parseRelativePath(raw);
    const target = path.resolve(usersRoot, relative);
    assertInsideRoot(usersRoot, target);
    const real = await fs.realpath(target).catch(() => {
      throw new AppError(404, 'NOT_FOUND', '目录不存在');
    });
    assertInsideRoot(usersRoot, real);
    const entries = await fs.readdir(real, { withFileTypes: true }).catch(() => []);
    const mapped = new Map(
      db.select().from(userRoots).all().map((root) => [root.relativePath, root.userId])
    );
    const folders = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const entryRelative = path.posix.join(relative, entry.name);
      const mappedUserId = mapped.get(entryRelative);
      const owner = mappedUserId
        ? db.select({ username: users.username }).from(users).where(eq(users.id, mappedUserId)).get()
        : null;
      folders.push({
        name: entry.name,
        path: `users/${entryRelative}`,
        mapped_user: owner?.username ?? null
      });
    }
    return { path: relative ? `users/${relative}` : 'users', folders };
  });

  app.get('/admin/system/status', { preHandler: adminGuard() }, async () => {
    const disk = await fs
      .statfs(path.resolve(config.nasUsersRoot))
      .then((stats) => {
        const total = Number(stats.bsize) * Number(stats.blocks);
        const free = Number(stats.bsize) * Number(stats.bavail);
        return { total_bytes: total, free_bytes: free, used_bytes: total - free };
      })
      .catch(() => null);

    let certificate: { valid_to: string } | { error: string } | null = null;
    if (config.caddyCertPath) {
      try {
        const pem = await fs.readFile(config.caddyCertPath, 'utf8');
        certificate = { valid_to: new Date(new X509Certificate(pem).validTo).toISOString() };
      } catch {
        certificate = { error: 'Caddy 证书不可读' };
      }
    }

    const backupRow = db.select().from(appSettings).where(eq(appSettings.key, 'backup.last_run')).get();
    let backup: unknown = null;
    if (backupRow?.value) {
      try {
        backup = JSON.parse(backupRow.value);
      } catch {
        backup = { raw: backupRow.value };
      }
    }

    return {
      version: APP_VERSION,
      node: process.version,
      uptime_seconds: Math.round(process.uptime()),
      disk,
      certificate,
      backup
    };
  });

  app.get('/admin/settings', { preHandler: adminGuard() }, async () => {
    const rows = db.select().from(appSettings).all();
    const map = new Map(rows.map((row) => [row.key, row.value]));
    return {
      audit_retention_days: Number(map.get('audit_retention_days') ?? 180),
      update_channel: map.get('update_channel') ?? 'stable'
    };
  });

  app.patch('/admin/settings', { preHandler: adminGuard() }, async (request) => {
    const input = settingsSchema.parse(request.body);
    const now = new Date().toISOString();
    const write = (key: string, value: string) => {
      db.insert(appSettings)
        .values({ key, value, updatedAt: now })
        .onConflictDoUpdate({ target: appSettings.key, set: { value, updatedAt: now } })
        .run();
    };
    if (input.audit_retention_days !== undefined) write('audit_retention_days', String(input.audit_retention_days));
    if (input.update_channel) write('update_channel', input.update_channel);
    writeAudit(db, request, {
      actorId: request.auth!.user.id,
      action: 'admin_settings_update',
      targetType: 'settings',
      metadata: input
    });
    return { ok: true };
  });
}
