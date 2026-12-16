import { mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_RECURSIVE_ENTRIES } from '../src/files/indexer.js';
import { authHeader, createTestContext, type TestContext } from './helpers.js';

type ListBody = {
  path: string;
  query?: string;
  folders: Array<{ name: string; path: string }>;
  files: Array<{ name: string; path: string }>;
  truncated?: boolean;
};

describe('recursive file listing', () => {
  let ctx: TestContext;
  let aliceToken: string;
  let aliceRoot: string;

  beforeEach(async () => {
    ctx = await createTestContext();
    const alice = await ctx.addUser({ username: 'alice', root: 'alice' });
    await ctx.addUser({ username: 'bob', root: 'bob' });
    aliceRoot = path.join(ctx.usersRoot, 'alice');

    await writeFile(path.join(aliceRoot, 'root.txt'), 'root\n', 'utf8');
    await mkdir(path.join(aliceRoot, '售前', '报价'), { recursive: true });
    await writeFile(path.join(aliceRoot, '售前', '价格表.txt'), 'price\n', 'utf8');
    await writeFile(path.join(aliceRoot, '售前', '报价', '清单.txt'), 'list\n', 'utf8');
    await mkdir(path.join(aliceRoot, '售后'), { recursive: true });
    await writeFile(path.join(aliceRoot, '售后', '说明.txt'), 'after\n', 'utf8');
    await mkdir(path.join(aliceRoot, '.quicktalk-trash'), { recursive: true });
    await writeFile(path.join(aliceRoot, '.quicktalk-trash', '已删除.txt'), 'trash\n', 'utf8');
    await writeFile(path.join(ctx.usersRoot, 'bob', 'secret.txt'), 'secret\n', 'utf8');

    const login = await ctx.login({
      username: 'alice',
      password: alice.password,
      deviceId: 'device-alice'
    });
    aliceToken = (login.json() as { access_token: string }).access_token;
  });

  afterEach(async () => {
    await ctx.close();
  });

  async function list(query: string): Promise<ListBody> {
    const res = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/files?${query}`,
      headers: authHeader(aliceToken)
    });
    expect(res.statusCode).toBe(200);
    return res.json() as ListBody;
  }

  it('keeps default direct listing and aggregates descendants when recursive=1', async () => {
    const direct = await list('');
    expect(direct.folders.map((row) => row.path).sort()).toEqual(['售前', '售后'].sort());
    expect(direct.files.map((row) => row.path)).toEqual(['root.txt']);
    expect(direct.truncated).toBe(false);

    const all = await list('recursive=1');
    expect(all.path).toBe('');
    expect(all.truncated).toBe(false);
    expect(all.folders.map((row) => row.path).sort()).toEqual(['售前', '售前/报价', '售后']);
    expect(all.files.map((row) => row.path).sort()).toEqual([
      'root.txt',
      '售前/报价/清单.txt',
      '售前/价格表.txt',
      '售后/说明.txt'
    ].sort());

    const subtree = await list(`path=${encodeURIComponent('售前')}&recursive=1`);
    expect(subtree.path).toBe('售前');
    expect(subtree.folders.map((row) => row.path)).toEqual(['售前/报价']);
    expect(subtree.files.map((row) => row.path).sort()).toEqual([
      '售前/报价/清单.txt',
      '售前/价格表.txt'
    ].sort());
    expect(subtree.files.map((row) => row.name)).not.toContain('root.txt');

    // 外部新增的深层文件在下次递归请求时能被发现。
    await writeFile(path.join(aliceRoot, '售前', '报价', '新报价.txt'), 'new\n', 'utf8');
    const refreshed = await list(`path=${encodeURIComponent('售前')}&recursive=1`);
    expect(refreshed.files.map((row) => row.path)).toContain('售前/报价/新报价.txt');

    // 外部删除后，递归视图不再返回旧索引。
    await rm(path.join(aliceRoot, '售前', '报价', '新报价.txt'));
    const afterDelete = await list(`path=${encodeURIComponent('售前')}&recursive=1`);
    expect(afterDelete.files.map((row) => row.path)).not.toContain('售前/报价/新报价.txt');
  });

  it('matches subtree prefixes literally without LIKE wildcards', async () => {
    const literal = path.join(aliceRoot, '折_扣%');
    const decoy = path.join(aliceRoot, '折X扣Y');
    await mkdir(literal, { recursive: true });
    await mkdir(decoy, { recursive: true });
    await writeFile(path.join(literal, '真.txt'), 'yes\n', 'utf8');
    await writeFile(path.join(decoy, '假.txt'), 'no\n', 'utf8');

    const scoped = await list(`path=${encodeURIComponent('折_扣%')}&recursive=1`);
    expect(scoped.files.map((row) => row.path)).toContain('折_扣%/真.txt');
    expect(scoped.files.map((row) => row.path)).not.toContain('折X扣Y/假.txt');
  });

  it('searches folders and files across the subtree', async () => {
    const byFile = await list(`recursive=1&q=${encodeURIComponent('价格')}`);
    expect(byFile.files.map((row) => row.path)).toEqual(['售前/价格表.txt']);
    expect(byFile.folders).toEqual([]);

    const byFolder = await list(`recursive=1&q=${encodeURIComponent('报价')}`);
    expect(byFolder.folders.map((row) => row.path)).toEqual(['售前/报价']);
    expect(byFolder.files).toEqual([]);

    const scoped = await list(`path=${encodeURIComponent('售后')}&recursive=1&q=${encodeURIComponent('价格')}`);
    expect(scoped.files).toEqual([]);
    expect(scoped.folders).toEqual([]);
  });

  it('skips symlink loops and escaping links during recursive walk', async () => {
    await symlink(
      path.join(ctx.usersRoot, 'bob'),
      path.join(aliceRoot, '售前', '外链'),
      'dir'
    );
    await symlink(
      path.join(aliceRoot, '售前'),
      path.join(aliceRoot, '售前', '循环'),
      'dir'
    );

    const all = await list('recursive=1');
    expect(all.files.map((row) => row.path)).not.toContain('售前/外链/secret.txt');
    expect(all.files.map((row) => row.path)).toContain('售前/价格表.txt');
    expect(all.folders.map((row) => row.path)).not.toContain('售前/外链');
    expect(all.files.some((row) => row.path.startsWith('售前/循环/循环'))).toBe(false);
  });

  it('caps total entries and reports truncated when the subtree is too large', async () => {
    const big = path.join(aliceRoot, '大量');
    await mkdir(big, { recursive: true });
    const names = Array.from({ length: MAX_RECURSIVE_ENTRIES + 1 }, (_, index) => `f-${index}.txt`);
    for (let offset = 0; offset < names.length; offset += 100) {
      await Promise.all(
        names.slice(offset, offset + 100).map((name) =>
          writeFile(path.join(big, name), 'x', 'utf8')
        )
      );
    }

    const all = await list('recursive=1');
    expect(all.truncated).toBe(true);
    expect(all.folders.length + all.files.length).toBeLessThanOrEqual(MAX_RECURSIVE_ENTRIES);

    const scoped = await list(`path=${encodeURIComponent('大量')}&recursive=1`);
    expect(scoped.truncated).toBe(true);
    expect(scoped.files.length).toBeLessThanOrEqual(MAX_RECURSIVE_ENTRIES);
  });
});
