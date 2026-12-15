import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq, isNull } from 'drizzle-orm';
import { auditLogs, refreshTokens } from '../src/db/schema.js';
import { authHeader, createTestContext, type TestContext } from './helpers.js';

describe('auth and device binding', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await createTestContext();
  });

  afterEach(async () => {
    await ctx.close();
  });

  it('requires password change before business APIs and updates password', async () => {
    const user = await ctx.addUser({ username: 'zhangsan', mustChangePassword: true, root: 'zhangsan' });
    const newPassword = randomBytes(12).toString('base64url');
    const login = await ctx.login({ username: 'zhangsan', password: user.password, deviceId: 'device-0001' });
    expect(login.statusCode).toBe(200);
    const session = login.json() as {
      access_token: string;
      refresh_token: string;
      must_change_password: boolean;
    };
    expect(session.must_change_password).toBe(true);

    const blocked = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/files',
      headers: authHeader(session.access_token)
    });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json()).toMatchObject({ code: 'PASSWORD_CHANGE_REQUIRED' });

    const weak = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/change-password',
      headers: authHeader(session.access_token),
      payload: { current_password: user.password, new_password: '123456' }
    });
    expect(weak.statusCode).toBe(400);
    expect(weak.json()).toMatchObject({ code: 'WEAK_PASSWORD' });

    const sameAsUsername = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/change-password',
      headers: authHeader(session.access_token),
      payload: { current_password: user.password, new_password: 'zhangsan' }
    });
    expect(sameAsUsername.statusCode).toBe(400);
    expect(sameAsUsername.json()).toMatchObject({ code: 'WEAK_PASSWORD' });

    const changed = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/change-password',
      headers: { ...authHeader(session.access_token), 'user-agent': 'QuickTalk-Test/0.1' },
      payload: { current_password: user.password, new_password: newPassword }
    });
    expect(changed.statusCode).toBe(204);

    const refreshed = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refresh_token: session.refresh_token }
    });
    expect(refreshed.statusCode).toBe(200);
    const newAccess = (refreshed.json() as { access_token: string }).access_token;

    const me = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: authHeader(newAccess)
    });
    expect(me.statusCode).toBe(200);
    expect((me.json() as { user: { must_change_password: boolean } }).user.must_change_password).toBe(false);

    const files = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/files',
      headers: authHeader(newAccess)
    });
    expect(files.statusCode).toBe(200);

    const oldLogin = await ctx.login({ username: 'zhangsan', password: user.password, deviceId: 'device-0001' });
    expect(oldLogin.statusCode).toBe(401);
    const newLogin = await ctx.login({ username: 'zhangsan', password: newPassword, deviceId: 'device-0001' });
    expect(newLogin.statusCode).toBe(200);

    const audited = ctx.client.db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, 'password_changed'), eq(auditLogs.actorId, user.id)))
      .get();
    expect(audited).toBeTruthy();
    expect(JSON.parse(audited!.metadataJson)).toMatchObject({ ip: '127.0.0.1', ua: 'QuickTalk-Test/0.1' });
  });

  it('enforces two active devices per account', async () => {
    const user = await ctx.addUser({ username: 'lisi' });
    for (const deviceId of ['device-0001', 'device-0002']) {
      const res = await ctx.login({ username: 'lisi', password: user.password, deviceId });
      expect(res.statusCode).toBe(200);
    }
    const third = await ctx.login({ username: 'lisi', password: user.password, deviceId: 'device-0003' });
    expect(third.statusCode).toBe(403);
    expect(third.json()).toMatchObject({ code: 'DEVICE_LIMIT' });
  });

  it('returns the same rotated refresh token for concurrent refresh requests', async () => {
    const user = await ctx.addUser({ username: 'wangwu' });
    const login = await ctx.login({ username: 'wangwu', password: user.password, deviceId: 'device-0001' });
    const first = login.json() as { refresh_token: string };

    const attempts = await Promise.all(
      Array.from({ length: 4 }, () =>
        ctx.app.inject({
          method: 'POST',
          url: '/api/v1/auth/refresh',
          payload: { refresh_token: first.refresh_token }
        })
      )
    );
    expect(attempts.map((res) => res.statusCode)).toEqual([200, 200, 200, 200]);
    const bodies = attempts.map((res) => res.json() as { refresh_token: string });
    expect(new Set(bodies.map((body) => body.refresh_token)).size).toBe(1);

    const active = ctx.client.db
      .select()
      .from(refreshTokens)
      .where(and(eq(refreshTokens.userId, user.id), isNull(refreshTokens.revokedAt)))
      .all();
    expect(active).toHaveLength(1);

    const next = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refresh_token: bodies[0]!.refresh_token }
    });
    expect(next.statusCode).toBe(200);
  });

  it('treats immediate reuse after rotation as a retry within the grace window', async () => {
    const user = await ctx.addUser({ username: 'wangwu' });
    const firstDevice = await ctx.login({ username: 'wangwu', password: user.password, deviceId: 'device-0001' });
    const secondDevice = await ctx.login({ username: 'wangwu', password: user.password, deviceId: 'device-0002' });
    const first = firstDevice.json() as { refresh_token: string };
    const other = secondDevice.json() as { refresh_token: string };

    const rotated = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refresh_token: first.refresh_token }
    });
    expect(rotated.statusCode).toBe(200);
    const second = rotated.json() as { refresh_token: string };

    const retry = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refresh_token: first.refresh_token }
    });
    expect(retry.statusCode).toBe(200);
    expect((retry.json() as { refresh_token: string }).refresh_token).toBe(second.refresh_token);

    const active = ctx.client.db
      .select()
      .from(refreshTokens)
      .where(and(eq(refreshTokens.userId, user.id), isNull(refreshTokens.revokedAt)))
      .all();
    expect(active).toHaveLength(2);

    const otherStillValid = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refresh_token: other.refresh_token }
    });
    expect(otherStillValid.statusCode).toBe(200);
  });

  it('rotates refresh tokens and revokes the family on replay after the grace window', async () => {
    const user = await ctx.addUser({ username: 'wangwu' });
    const login = await ctx.login({ username: 'wangwu', password: user.password, deviceId: 'device-0001' });
    const first = login.json() as { refresh_token: string };

    const rotated = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refresh_token: first.refresh_token }
    });
    expect(rotated.statusCode).toBe(200);
    const second = rotated.json() as { refresh_token: string };

    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + 61_000);

      const replay = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/refresh',
        payload: { refresh_token: first.refresh_token }
      });
      expect(replay.statusCode).toBe(401);

      const afterReplay = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/refresh',
        payload: { refresh_token: second.refresh_token }
      });
      expect(afterReplay.statusCode).toBe(401);
    } finally {
      vi.useRealTimers();
    }

    const active = ctx.client.db
      .select()
      .from(refreshTokens)
      .where(and(eq(refreshTokens.userId, user.id), isNull(refreshTokens.revokedAt)))
      .all();
    expect(active).toHaveLength(0);
  });

  it('revokes other devices when the password changes', async () => {
    const user = await ctx.addUser({ username: 'zhaoliu' });
    const nextPassword = randomBytes(12).toString('base64url');
    const first = await ctx.login({ username: 'zhaoliu', password: user.password, deviceId: 'device-0001' });
    const second = await ctx.login({ username: 'zhaoliu', password: user.password, deviceId: 'device-0002' });
    const firstBody = first.json() as { access_token: string; refresh_token: string };
    const secondBody = second.json() as { access_token: string; refresh_token: string };

    const changed = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/change-password',
      headers: authHeader(firstBody.access_token),
      payload: { current_password: user.password, new_password: nextPassword }
    });
    expect(changed.statusCode).toBe(204);

    const other = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refresh_token: secondBody.refresh_token }
    });
    expect(other.statusCode).toBe(401);

    const oldAccess = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: authHeader(secondBody.access_token)
    });
    expect(oldAccess.statusCode).toBe(401);

    const current = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refresh_token: firstBody.refresh_token }
    });
    expect(current.statusCode).toBe(200);
    const freshAccess = (current.json() as { access_token: string }).access_token;
    const me = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: authHeader(freshAccess)
    });
    expect(me.statusCode).toBe(200);
  });

  it('locks the account after five failed attempts', async () => {
    const user = await ctx.addUser({ username: 'sunyi' });
    for (let i = 0; i < 5; i += 1) {
      const failed = await ctx.login({
        username: 'sunyi',
        password: randomBytes(12).toString('base64url'),
        deviceId: 'device-0001'
      });
      expect(failed.statusCode).toBe(401);
    }
    const locked = await ctx.login({ username: 'sunyi', password: user.password, deviceId: 'device-0001' });
    expect(locked.statusCode).toBe(429);
    expect(locked.json()).toMatchObject({ code: 'ACCOUNT_LOCKED' });
  });
});
