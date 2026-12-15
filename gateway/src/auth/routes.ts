import { randomUUID } from 'node:crypto';
import { and, desc, eq, gte, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import { writeAudit } from '../audit.js';
import { auditLogs, devices, refreshTokens, userRoots, users } from '../db/schema.js';
import type { AppDb } from '../db/types.js';
import { AppError } from '../errors.js';
import { assertNewPassword, hashPassword, verifyPassword } from './password.js';
import {
  createAccessToken,
  createRefreshToken,
  hashToken,
  verifyRefreshToken
} from './tokens.js';
import { createAuthGuard } from './guard.js';

const loginSchema = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(256),
  device_id: z.string().trim().min(8).max(128),
  device_name: z.string().trim().min(1).max(128).default('这台设备'),
  platform: z.enum(['windows', 'macos', 'web'])
});

const refreshSchema = z.object({
  refresh_token: z.string().min(1)
});

const logoutSchema = z.object({
  refresh_token: z.string().min(1).optional()
});

const changePasswordSchema = z.object({
  current_password: z.string().min(1).max(256),
  new_password: z.string().min(1).max(256)
});

const failedLoginWindowMs = 15 * 60 * 1000;
const maxFailedLogins = 5;

function isLocked(db: AppDb, username: string): boolean {
  const cutoff = new Date(Date.now() - failedLoginWindowMs).toISOString();
  const events = db
    .select({ action: auditLogs.action })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.targetId, username),
        inArray(auditLogs.action, ['login', 'login_failed']),
        gte(auditLogs.createdAt, cutoff)
      )
    )
    .orderBy(desc(auditLogs.createdAt))
    .all();

  let failures = 0;
  for (const event of events) {
    if (event.action === 'login') break;
    failures += 1;
  }
  return failures >= maxFailedLogins;
}

function publicUser(user: typeof users.$inferSelect) {
  return {
    id: user.id,
    username: user.username,
    display_name: user.displayName,
    role: user.role,
    must_change_password: user.mustChangePassword
  };
}

type RefreshResponse = {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  must_change_password: boolean;
};

// 轮换后的短宽限期：同一次过期触发的并发刷新，或响应丢失后的重试，
// 都拿到同一组新令牌，避免被误判为重放而撤销该用户全部会话。
const REFRESH_REPLAY_GRACE_MS = 60_000;

export function registerAuthRoutes(app: FastifyInstance, config: AppConfig, db: AppDb) {
  const authGuard = createAuthGuard(config, db);
  const refreshInFlight = new Map<string, Promise<RefreshResponse>>();
  const recentRefreshes = new Map<string, { refreshToken: string; expiresAtMs: number }>();

  function pruneRecentRefreshes(nowMs: number) {
    for (const [tokenHash, entry] of recentRefreshes) {
      if (entry.expiresAtMs <= nowMs) recentRefreshes.delete(tokenHash);
    }
  }

  async function performRefresh(refreshToken: string, tokenHash: string): Promise<RefreshResponse> {
    const claims = await verifyRefreshToken(config, refreshToken);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    pruneRecentRefreshes(nowMs);

    const stored = db.select().from(refreshTokens).where(eq(refreshTokens.tokenHash, tokenHash)).get();
    if (!stored || stored.userId !== claims.sub || stored.deviceId !== claims.deviceId) {
      throw new AppError(401, 'AUTH_REQUIRED', '登录状态已失效');
    }
    if (stored.revokedAt || stored.expiresAt <= nowIso) {
      if (stored.revokedAt && stored.revokeReason === 'rotated') {
        const cached = recentRefreshes.get(tokenHash);
        if (cached && cached.expiresAtMs > nowMs) {
          const replacement = db
            .select()
            .from(refreshTokens)
            .where(eq(refreshTokens.tokenHash, hashToken(cached.refreshToken)))
            .get();
          const user = db.select().from(users).where(eq(users.id, stored.userId)).get();
          const device = db
            .select()
            .from(devices)
            .where(and(eq(devices.id, stored.deviceId), eq(devices.userId, stored.userId), isNull(devices.revokedAt)))
            .get();
          if (
            replacement &&
            replacement.userId === stored.userId &&
            replacement.deviceId === stored.deviceId &&
            !replacement.revokedAt &&
            replacement.expiresAt > nowIso &&
            user &&
            user.status === 'active' &&
            device
          ) {
            const accessToken = await createAccessToken(config, {
              userId: user.id,
              role: user.role,
              deviceId: device.id,
              tokenVersion: user.tokenVersion
            });
            return {
              access_token: accessToken,
              refresh_token: cached.refreshToken,
              expires_in: config.accessTokenTtlSeconds,
              must_change_password: user.mustChangePassword
            };
          }
        }
        // 只有超过宽限期的复用才按重放处理，撤销该用户全部会话；
        // 改密/解绑/退出导致的撤销只拒绝当前令牌，避免误伤其他设备。
        const rotatedAtMs = Date.parse(stored.revokedAt);
        const withinGrace = Number.isFinite(rotatedAtMs) && nowMs - rotatedAtMs <= REFRESH_REPLAY_GRACE_MS;
        if (!withinGrace) {
          db.update(refreshTokens)
            .set({ revokedAt: nowIso, revokeReason: 'replay' })
            .where(and(eq(refreshTokens.userId, stored.userId), isNull(refreshTokens.revokedAt)))
            .run();
        }
      }
      throw new AppError(401, 'AUTH_REQUIRED', '登录状态已失效');
    }

    const user = db.select().from(users).where(eq(users.id, stored.userId)).get();
    const device = db
      .select()
      .from(devices)
      .where(and(eq(devices.id, stored.deviceId), eq(devices.userId, stored.userId), isNull(devices.revokedAt)))
      .get();
    if (!user || user.status !== 'active' || !device) {
      throw new AppError(401, 'AUTH_REQUIRED', '登录状态已失效');
    }

    const nextRefresh = await createRefreshToken(config, { userId: user.id, deviceId: device.id });
    db.transaction((tx) => {
      tx.update(refreshTokens)
        .set({ revokedAt: nowIso, revokeReason: 'rotated' })
        .where(eq(refreshTokens.id, stored.id))
        .run();
      tx.insert(refreshTokens)
        .values({
          id: randomUUID(),
          userId: user.id,
          deviceId: device.id,
          tokenHash: hashToken(nextRefresh.token),
          expiresAt: nextRefresh.expiresAt.toISOString()
        })
        .run();
    });

    const accessToken = await createAccessToken(config, {
      userId: user.id,
      role: user.role,
      deviceId: device.id,
      tokenVersion: user.tokenVersion
    });
    const result: RefreshResponse = {
      access_token: accessToken,
      refresh_token: nextRefresh.token,
      expires_in: config.accessTokenTtlSeconds,
      must_change_password: user.mustChangePassword
    };
    recentRefreshes.set(tokenHash, {
      refreshToken: nextRefresh.token,
      expiresAtMs: Date.now() + REFRESH_REPLAY_GRACE_MS
    });
    return result;
  }

  app.post('/auth/login', async (request) => {
    const input = loginSchema.parse(request.body);

    if (isLocked(db, input.username)) {
      throw new AppError(429, 'ACCOUNT_LOCKED', '尝试次数过多，请 15 分钟后再试');
    }

    const user = db.select().from(users).where(eq(users.username, input.username)).get();
    if (!user || user.status !== 'active' || !(await verifyPassword(user.passwordHash, input.password))) {
      writeAudit(db, request, {
        action: 'login_failed',
        targetType: 'account',
        targetId: input.username,
        metadata: { reason: !user ? 'unknown_user' : user.status !== 'active' ? 'disabled' : 'bad_password' }
      });
      throw new AppError(401, 'INVALID_CREDENTIALS', '用户名或密码错误');
    }

    let device = db
      .select()
      .from(devices)
      .where(and(eq(devices.userId, user.id), eq(devices.deviceId, input.device_id)))
      .get();

    const activeDevices = db
      .select({ id: devices.id })
      .from(devices)
      .where(and(eq(devices.userId, user.id), isNull(devices.revokedAt)))
      .all();

    if (!device) {
      if (activeDevices.length >= 2) {
        writeAudit(db, request, {
          actorId: user.id,
          action: 'device_limit_rejected',
          targetType: 'device',
          targetId: input.device_id,
          metadata: { platform: input.platform }
        });
        throw new AppError(403, 'DEVICE_LIMIT', '设备已达上限，请联系管理员解绑');
      }
      device = {
        id: randomUUID(),
        userId: user.id,
        platform: input.platform,
        deviceId: input.device_id,
        name: input.device_name,
        lastSeenAt: new Date().toISOString(),
        revokedAt: null,
        createdAt: new Date().toISOString()
      };
      db.insert(devices).values(device).run();
      writeAudit(db, request, {
        actorId: user.id,
        action: 'device_registered',
        targetType: 'device',
        targetId: device.id,
        metadata: { device_id: input.device_id, platform: input.platform }
      });
    } else {
      if (device.revokedAt) {
        if (activeDevices.length >= 2) {
          throw new AppError(403, 'DEVICE_LIMIT', '设备已达上限，请联系管理员解绑');
        }
        db.update(devices)
          .set({ revokedAt: null, name: input.device_name, platform: input.platform, lastSeenAt: new Date().toISOString() })
          .where(eq(devices.id, device.id))
          .run();
      } else {
        db.update(devices)
          .set({ name: input.device_name, platform: input.platform, lastSeenAt: new Date().toISOString() })
          .where(eq(devices.id, device.id))
          .run();
      }
    }

    const accessToken = await createAccessToken(config, {
      userId: user.id,
      role: user.role,
      deviceId: device.id,
      tokenVersion: user.tokenVersion
    });
    const refresh = await createRefreshToken(config, { userId: user.id, deviceId: device.id });
    db.insert(refreshTokens)
      .values({
        id: randomUUID(),
        userId: user.id,
        deviceId: device.id,
        tokenHash: hashToken(refresh.token),
        expiresAt: refresh.expiresAt.toISOString()
      })
      .run();

    writeAudit(db, request, {
      actorId: user.id,
      action: 'login',
      targetType: 'user',
      targetId: user.id,
      metadata: { device_id: input.device_id }
    });

    return {
      access_token: accessToken,
      refresh_token: refresh.token,
      expires_in: config.accessTokenTtlSeconds,
      must_change_password: user.mustChangePassword,
      user: publicUser(user),
      device_id: device.id
    };
  });

  app.post('/auth/refresh', async (request) => {
    const input = refreshSchema.parse(request.body);
    const tokenHash = hashToken(input.refresh_token);
    const pending = refreshInFlight.get(tokenHash);
    if (pending) return pending;

    const task = performRefresh(input.refresh_token, tokenHash).finally(() => {
      refreshInFlight.delete(tokenHash);
    });
    refreshInFlight.set(tokenHash, task);
    return task;
  });

  app.post('/auth/logout', async (request, reply) => {
    const input = logoutSchema.parse(request.body);
    if (input.refresh_token) {
      const tokenHash = hashToken(input.refresh_token);
      const stored = db.select().from(refreshTokens).where(eq(refreshTokens.tokenHash, tokenHash)).get();
      if (stored && !stored.revokedAt) {
        db.update(refreshTokens)
          .set({ revokedAt: new Date().toISOString(), revokeReason: 'logout' })
          .where(eq(refreshTokens.id, stored.id))
          .run();
        writeAudit(db, request, {
          actorId: stored.userId,
          action: 'logout',
          targetType: 'user',
          targetId: stored.userId,
          metadata: { device_id: stored.deviceId }
        });
      }
    }
    return reply.status(204).send();
  });

  app.get('/auth/me', { preHandler: authGuard({ allowWhenPasswordChange: true }) }, async (request) => {
    const auth = request.auth!;
    const root = db.select().from(userRoots).where(eq(userRoots.userId, auth.user.id)).get();
    return {
      user: publicUser(auth.user),
      device_id: auth.deviceId,
      root: root
        ? {
            path: `users/${root.relativePath}`,
            relative_path: root.relativePath,
            quota_bytes: root.quotaBytes
          }
        : null
    };
  });

  app.post(
    '/auth/change-password',
    { preHandler: authGuard({ allowWhenPasswordChange: true }) },
    async (request, reply) => {
      const auth = request.auth!;
      const input = changePasswordSchema.parse(request.body);

      if (!(await verifyPassword(auth.user.passwordHash, input.current_password))) {
        throw new AppError(400, 'INVALID_CURRENT_PASSWORD', '当前密码不正确');
      }
      assertNewPassword(input.new_password, auth.user.username);

      const passwordHash = await hashPassword(input.new_password);
      const now = new Date().toISOString();
      db.transaction((tx) => {
        tx.update(users)
          .set({
            passwordHash,
            mustChangePassword: false,
            tokenVersion: sql`${users.tokenVersion} + 1`,
            updatedAt: now
          })
          .where(eq(users.id, auth.user.id))
          .run();
        tx.update(refreshTokens)
          .set({ revokedAt: now, revokeReason: 'password_changed' })
          .where(
            and(
              eq(refreshTokens.userId, auth.user.id),
              ne(refreshTokens.deviceId, auth.deviceId),
              isNull(refreshTokens.revokedAt)
            )
          )
          .run();
      });

      writeAudit(db, request, {
        actorId: auth.user.id,
        action: 'password_changed',
        targetType: 'user',
        targetId: auth.user.id,
        metadata: { device_id: auth.deviceId }
      });
      return reply.status(204).send();
    }
  );

  app.get('/devices', { preHandler: authGuard() }, async (request) => {
    const auth = request.auth!;
    const rows = db
      .select()
      .from(devices)
      .where(and(eq(devices.userId, auth.user.id), isNull(devices.revokedAt)))
      .all();
    return {
      devices: rows.map((device) => ({
        id: device.id,
        name: device.name,
        platform: device.platform,
        last_seen_at: device.lastSeenAt,
        created_at: device.createdAt,
        current: device.id === auth.deviceId
      }))
    };
  });

  app.delete('/devices/:id', { preHandler: authGuard() }, async (request, reply) => {
    const auth = request.auth!;
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const device = db
      .select()
      .from(devices)
      .where(and(eq(devices.id, params.id), eq(devices.userId, auth.user.id), isNull(devices.revokedAt)))
      .get();
    if (!device) {
      throw new AppError(404, 'NOT_FOUND', '设备不存在');
    }

    const now = new Date().toISOString();
    db.transaction((tx) => {
      tx.update(devices).set({ revokedAt: now }).where(eq(devices.id, device.id)).run();
      tx.update(refreshTokens)
        .set({ revokedAt: now, revokeReason: 'device_revoked' })
        .where(and(eq(refreshTokens.deviceId, device.id), isNull(refreshTokens.revokedAt)))
        .run();
    });
    writeAudit(db, request, {
      actorId: auth.user.id,
      action: 'device_revoked',
      targetType: 'device',
      targetId: device.id,
      metadata: { self: device.id === auth.deviceId }
    });
    return reply.status(204).send();
  });
}
