import { randomUUID } from 'node:crypto';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { userRoots } from '../src/db/schema.js';
import { authHeader, createTestContext, type TestContext } from './helpers.js';

describe('user root isolation', () => {
  let ctx: TestContext;
  let aliceToken: string;
  let bobToken: string;

  beforeEach(async () => {
    ctx = await createTestContext();
    const alice = await ctx.addUser({ username: 'alice', root: 'alice' });
    const bob = await ctx.addUser({ username: 'bob', root: 'bob' });

    const aliceRoot = path.join(ctx.usersRoot, 'alice');
    await mkdir(path.join(aliceRoot, '售前'), { recursive: true });
    await writeFile(path.join(aliceRoot, '售前', '价格表.txt'), 'alice price\n', 'utf8');
    await writeFile(path.join(ctx.usersRoot, 'bob', 'secret.txt'), 'bob secret\n', 'utf8');
    await symlink(path.join(ctx.usersRoot, 'bob'), path.join(aliceRoot, 'link'), 'dir');

    const aliceLogin = await ctx.login({ username: 'alice', password: alice.password, deviceId: 'device-alice' });
    const bobLogin = await ctx.login({ username: 'bob', password: bob.password, deviceId: 'device-bob' });
    aliceToken = (aliceLogin.json() as { access_token: string }).access_token;
    bobToken = (bobLogin.json() as { access_token: string }).access_token;
  });

  afterEach(async () => {
    await ctx.close();
  });

  it('lists folders and files inside the user root', async () => {
    const root = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/files',
      headers: authHeader(aliceToken)
    });
    expect(root.statusCode).toBe(200);
    const rootBody = root.json() as {
      path: string;
      folders: Array<{ name: string; path: string }>;
      files: unknown[];
    };
    expect(rootBody.path).toBe('');
    expect(rootBody.folders).toEqual([{ name: '售前', path: '售前' }]);
    expect(rootBody.files).toEqual([]);

    const presale = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/files?path=${encodeURIComponent('售前')}`,
      headers: authHeader(aliceToken)
    });
    expect(presale.statusCode).toBe(200);
    expect((presale.json() as { files: Array<{ name: string; kind: string }> }).files).toMatchObject([
      { name: '价格表.txt', kind: 'document' }
    ]);

    const folders = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/folders?path=${encodeURIComponent('售前')}`,
      headers: authHeader(aliceToken)
    });
    expect(folders.statusCode).toBe(200);
    expect((folders.json() as { folders: unknown[] }).folders).toEqual([]);

    const search = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/files?path=${encodeURIComponent('售前')}&q=${encodeURIComponent('价格')}`,
      headers: authHeader(aliceToken)
    });
    expect(search.statusCode).toBe(200);
    expect((search.json() as { files: Array<{ name: string }> }).files.map((row) => row.name)).toEqual([
      '价格表.txt'
    ]);

    const noMatch = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/files?q=${encodeURIComponent('不存在')}`,
      headers: authHeader(aliceToken)
    });
    expect((noMatch.json() as { files: unknown[] }).files).toEqual([]);
  });

  it('rejects parent traversal and cross-user access', async () => {
    for (const target of ['../bob', '..%2Fbob', '/etc', '售前/../..']) {
      const res = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/files?path=${target}`,
        headers: authHeader(aliceToken)
      });
      expect(res.statusCode, target).toBe(400);
      expect(res.json()).toMatchObject({ code: 'PATH_INVALID' });
    }

    const bobView = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/files',
      headers: authHeader(bobToken)
    });
    expect(bobView.statusCode).toBe(200);
    const bobBody = bobView.json() as { files: Array<{ name: string }> };
    expect(bobBody.files.map((file) => file.name)).toContain('secret.txt');
    expect(bobBody.files.map((file) => file.name)).not.toContain('价格表.txt');
  });

  it('rejects a symlink that escapes the user root', async () => {
    const res = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/files?path=link',
      headers: authHeader(aliceToken)
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: 'PATH_INVALID' });
  });

  it('keeps one directory mapped to one user', async () => {
    const extra = await ctx.addUser({ username: 'carol' });
    expect(() =>
      ctx.client.db
        .insert(userRoots)
        .values({
          id: randomUUID(),
          userId: extra.id,
          relativePath: 'bob',
          quotaBytes: 1024,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        })
        .run()
    ).toThrow();
  });
});
