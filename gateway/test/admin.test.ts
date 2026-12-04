import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { authHeader, createTestContext, type TestContext } from './helpers.js';

describe('admin users, audit and settings', () => {
  let ctx: TestContext;
  let adminToken: string;
  let userToken: string;
  let createdUserId: string;

  beforeEach(async () => {
    ctx = await createTestContext();
    const admin = await ctx.addUser({ username: 'admin', role: 'admin' });
    const normal = await ctx.addUser({ username: 'normal', root: 'normal' });
    await fs.mkdir(path.join(ctx.usersRoot, 'newuser'), { recursive: true });
    await fs.mkdir(path.join(ctx.usersRoot, 'other'), { recursive: true });

    const adminLogin = await ctx.login({ username: 'admin', password: admin.password, deviceId: 'device-admin' });
    const userLogin = await ctx.login({ username: 'normal', password: normal.password, deviceId: 'device-normal' });
    adminToken = (adminLogin.json() as { access_token: string }).access_token;
    userToken = (userLogin.json() as { access_token: string }).access_token;

    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/admin/users',
      headers: authHeader(adminToken),
      payload: {
        username: 'newuser',
        display_name: '新用户',
        root_path: 'users/newuser',
        quota_gb: 5
      }
    });
    expect(created.statusCode).toBe(201);
    createdUserId = (created.json() as { id: string }).id;
  });

  afterEach(async () => {
    await ctx.close();
  });

  it('blocks normal users and creates users with unique roots', async () => {
    const blocked = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/admin/users',
      headers: authHeader(userToken)
    });
    expect(blocked.statusCode).toBe(403);

    const list = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/admin/users',
      headers: authHeader(adminToken)
    });
    expect(list.statusCode).toBe(200);
    const body = list.json() as { users: Array<{ username: string; root_path: string; quota_bytes: number }> };
    expect(body.users.find((user) => user.username === 'newuser')).toMatchObject({
      root_path: 'users/newuser',
      quota_bytes: 5 * 1024 * 1024 * 1024
    });

    const duplicate = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/admin/users',
      headers: authHeader(adminToken),
      payload: {
        username: 'another',
        display_name: '另一个',
        root_path: 'users/newuser',
        quota_gb: 10
      }
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json()).toMatchObject({ code: 'PATH_IN_USE' });
  });

  it('resets quota and root, and resets password sessions', async () => {
    const quota = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/users/${createdUserId}/quota`,
      headers: authHeader(adminToken),
      payload: { quota_gb: 8 }
    });
    expect(quota.statusCode).toBe(200);
    expect((quota.json() as { quota_bytes: number }).quota_bytes).toBe(8 * 1024 * 1024 * 1024);

    const root = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/users/${createdUserId}/root`,
      headers: authHeader(adminToken),
      payload: { path: 'users/other' }
    });
    expect(root.statusCode).toBe(200);
    expect(root.json()).toMatchObject({ path: 'users/other' });

    const login = await ctx.login({
      username: 'newuser',
      password: ctx.initialPassword,
      deviceId: 'device-new'
    });
    expect(login.statusCode).toBe(200);
    const before = (login.json() as { access_token: string }).access_token;

    const reset = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/admin/users/${createdUserId}/password-reset`,
      headers: authHeader(adminToken)
    });
    expect(reset.statusCode).toBe(204);

    const oldAccess = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: authHeader(before)
    });
    expect(oldAccess.statusCode).toBe(401);
  });

  it('manages devices and disables users', async () => {
    const login = await ctx.login({
      username: 'newuser',
      password: ctx.initialPassword,
      deviceId: 'device-new'
    });
    expect(login.statusCode).toBe(200);

    const devices = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/admin/users/${createdUserId}/devices`,
      headers: authHeader(adminToken)
    });
    expect(devices.statusCode).toBe(200);
    const deviceId = (devices.json() as { devices: Array<{ id: string }> }).devices[0]?.id;
    expect(deviceId).toBeTruthy();

    const revoke = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/admin/users/${createdUserId}/devices/${deviceId}`,
      headers: authHeader(adminToken)
    });
    expect(revoke.statusCode).toBe(204);

    const disabled = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/users/${createdUserId}`,
      headers: authHeader(adminToken),
      payload: { status: 'disabled' }
    });
    expect(disabled.statusCode).toBe(200);

    const blockedLogin = await ctx.login({
      username: 'newuser',
      password: ctx.initialPassword,
      deviceId: 'device-new-2'
    });
    expect(blockedLogin.statusCode).toBe(401);
  });

  it('supports bulk actions and CSV export', async () => {
    const bulk = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/admin/users/bulk',
      headers: authHeader(adminToken),
      payload: { action: 'disable', user_ids: [createdUserId] }
    });
    expect(bulk.statusCode).toBe(200);
    expect((bulk.json() as { success: string[] }).success).toContain(createdUserId);

    const usersCsv = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/admin/users/export',
      headers: authHeader(adminToken)
    });
    expect(usersCsv.statusCode).toBe(200);
    expect(usersCsv.headers['content-type']).toContain('text/csv');
    expect(usersCsv.body).toContain('用户名');
    expect(usersCsv.body).toContain('newuser');

    const auditCsv = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/admin/audit/export',
      headers: authHeader(adminToken)
    });
    expect(auditCsv.statusCode).toBe(200);
    expect(auditCsv.body).toContain('动作');
    expect(auditCsv.body).toContain('admin_bulk');
  });

  it('returns dashboard, audit, tree and settings', async () => {
    const dashboard = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/admin/dashboard',
      headers: authHeader(adminToken)
    });
    expect(dashboard.statusCode).toBe(200);
    expect((dashboard.json() as { users: { total: number } }).users.total).toBe(2);

    const audit = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/admin/audit?action=admin_user_create',
      headers: authHeader(adminToken)
    });
    expect(audit.statusCode).toBe(200);
    expect((audit.json() as { total: number }).total).toBeGreaterThan(0);

    const tree = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/admin/nas/tree?path=users',
      headers: authHeader(adminToken)
    });
    expect(tree.statusCode).toBe(200);
    expect((tree.json() as { folders: Array<{ name: string; mapped_user: string | null }> }).folders).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'newuser', mapped_user: 'newuser' }),
        expect.objectContaining({ name: 'normal', mapped_user: 'normal' })
      ])
    );

    const status = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/admin/system/status',
      headers: authHeader(adminToken)
    });
    expect(status.statusCode).toBe(200);
    expect((status.json() as { disk: { total_bytes: number } | null }).disk?.total_bytes).toBeGreaterThan(0);

    const settings = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/admin/settings',
      headers: authHeader(adminToken)
    });
    expect(settings.json()).toMatchObject({ audit_retention_days: 180, update_channel: 'stable' });

    const update = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/settings',
      headers: authHeader(adminToken),
      payload: { audit_retention_days: 90, update_channel: 'beta' }
    });
    expect(update.statusCode).toBe(200);
  });
});
