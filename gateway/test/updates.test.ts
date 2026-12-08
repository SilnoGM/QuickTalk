import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestContext } from './helpers.js';

// 桌面端 electron-updater 从 <gateway>/updates/ 读取 latest*.yml 与安装包。
describe('desktop update feed', () => {
  let cleanup: (() => Promise<void>) | null = null;

  afterEach(async () => {
    if (cleanup) await cleanup();
    cleanup = null;
  });

  it('serves update metadata and packages without cache headers', async () => {
    const updatesDir = await mkdtemp(path.join(os.tmpdir(), 'quicktalk-updates-'));
    await writeFile(path.join(updatesDir, 'latest-mac.yml'), 'version: 1.0.1\n', 'utf8');
    await writeFile(path.join(updatesDir, 'QuickTalk-1.0.1-arm64.zip'), 'zip-bytes');
    const ctx = await createTestContext({ updatesDir });
    cleanup = async () => {
      await ctx.close();
      await rm(updatesDir, { recursive: true, force: true });
    };

    const metadata = await ctx.app.inject({
      method: 'GET',
      url: '/updates/latest-mac.yml'
    });
    expect(metadata.statusCode).toBe(200);
    expect(metadata.body).toContain('version: 1.0.1');
    expect(metadata.headers['cache-control']).toBeUndefined();

    const archive = await ctx.app.inject({
      method: 'GET',
      url: '/updates/QuickTalk-1.0.1-arm64.zip'
    });
    expect(archive.statusCode).toBe(200);
    expect(archive.body).toBe('zip-bytes');
  });

  it('returns 404 when the update directory is missing', async () => {
    const ctx = await createTestContext({ updatesDir: '/path/does/not/exist' });
    cleanup = () => ctx.close();

    const res = await ctx.app.inject({ method: 'GET', url: '/updates/latest.yml' });
    expect(res.statusCode).toBe(404);
  });
});
