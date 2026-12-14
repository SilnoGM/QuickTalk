import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestContext } from './helpers.js';

const MAC_MANIFEST = `version: 2.2.0
files:
  - url: QuickTalk-2.2.0-arm64.zip
    sha512: zip-hash
    size: 118790696
  - url: QuickTalk-2.2.0-arm64.dmg
    sha512: dmg-hash
    size: 123001736
path: QuickTalk-2.2.0-arm64.zip
releaseNotes: |
  新增素材管理窗口
`;

const WIN_MANIFEST = `version: 2.2.0
files:
  - url: QuickTalk-2.2.0-x64-setup.exe
    sha512: exe-hash
    size: 123392782
path: QuickTalk-2.2.0-x64-setup.exe
`;

// 官网下载按钮只指向最新版：mac 选 dmg（不是自动更新用的 zip），win 选 exe。
describe('latest downloads', () => {
  let cleanup: (() => Promise<void>) | null = null;

  afterEach(async () => {
    if (cleanup) await cleanup();
    cleanup = null;
  });

  async function createUpdatesFixture(manifests: {
    mac?: string;
    win?: string;
    files?: string[];
  }) {
    const updatesDir = await mkdtemp(path.join(os.tmpdir(), 'quicktalk-downloads-'));
    if (manifests.mac !== undefined) {
      await writeFile(path.join(updatesDir, 'latest-mac.yml'), manifests.mac);
    }
    if (manifests.win !== undefined) {
      await writeFile(path.join(updatesDir, 'latest.yml'), manifests.win);
    }
    for (const file of manifests.files ?? []) {
      if (file !== path.basename(file)) throw new Error('fixture only accepts basenames');
      const target = path.join(updatesDir, file);
      if (!target.startsWith(`${updatesDir}${path.sep}`)) throw new Error('fixture path out of bounds');
      await writeFile(target, `bytes:${file}`);
    }
    return updatesDir;
  }

  it('redirects macOS to the dmg in the latest manifest', async () => {
    const updatesDir = await createUpdatesFixture({
      mac: MAC_MANIFEST,
      win: WIN_MANIFEST,
      files: ['QuickTalk-2.2.0-arm64.zip', 'QuickTalk-2.2.0-arm64.dmg', 'QuickTalk-2.2.0-x64-setup.exe']
    });
    const ctx = await createTestContext({ updatesDir });
    cleanup = async () => {
      await ctx.close();
      await rm(updatesDir, { recursive: true, force: true });
    };

    const res = await ctx.app.inject({ method: 'GET', url: '/download/mac' });
    expect(res.statusCode).toBe(302);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers.location).toBe('/updates/QuickTalk-2.2.0-arm64.dmg');

    const followed = await ctx.app.inject({ method: 'GET', url: res.headers.location as string });
    expect(followed.statusCode).toBe(200);
    expect(followed.body).toBe('bytes:QuickTalk-2.2.0-arm64.dmg');
  });

  it('redirects Windows to the exe in the latest manifest', async () => {
    const updatesDir = await createUpdatesFixture({
      mac: MAC_MANIFEST,
      win: WIN_MANIFEST,
      files: ['QuickTalk-2.2.0-arm64.dmg', 'QuickTalk-2.2.0-x64-setup.exe']
    });
    const ctx = await createTestContext({ updatesDir });
    cleanup = async () => {
      await ctx.close();
      await rm(updatesDir, { recursive: true, force: true });
    };

    const res = await ctx.app.inject({ method: 'GET', url: '/download/win' });
    expect(res.statusCode).toBe(302);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers.location).toBe('/updates/QuickTalk-2.2.0-x64-setup.exe');
  });

  it('falls back to the manifest path when files entries are absent', async () => {
    const updatesDir = await createUpdatesFixture({
      win: 'version: 2.2.0\npath: QuickTalk-2.2.0-x64-setup.exe\n',
      files: ['QuickTalk-2.2.0-x64-setup.exe']
    });
    const ctx = await createTestContext({ updatesDir });
    cleanup = async () => {
      await ctx.close();
      await rm(updatesDir, { recursive: true, force: true });
    };

    const res = await ctx.app.inject({ method: 'GET', url: '/download/win' });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/updates/QuickTalk-2.2.0-x64-setup.exe');
  });

  it('returns 503 html when the manifest or package is missing', async () => {
    const updatesDir = await createUpdatesFixture({
      mac: 'version: 2.2.0\npath: QuickTalk-9.9.9-arm64.zip\n'
    });
    const ctx = await createTestContext({ updatesDir });
    cleanup = async () => {
      await ctx.close();
      await rm(updatesDir, { recursive: true, force: true });
    };

    for (const url of ['/download/mac', '/download/win']) {
      const res = await ctx.app.inject({ method: 'GET', url });
      expect(res.statusCode).toBe(503);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['content-type']).toContain('text/html');
      expect(res.body).toContain('安装包暂未就绪');
    }
  });

  it('rejects unsafe artifact paths from the manifest', async () => {
    const base = await mkdtemp(path.join(os.tmpdir(), 'quicktalk-downloads-unsafe-'));
    const updatesDir = path.join(base, 'updates');
    await mkdir(updatesDir);
    await writeFile(path.join(updatesDir, 'latest-mac.yml'), 'version: 2.2.0\nfiles:\n  - url: ../secret.dmg\n');
    await writeFile(path.join(base, 'secret.dmg'), 'secret');
    const ctx = await createTestContext({ updatesDir });
    cleanup = async () => {
      await ctx.close();
      await rm(base, { recursive: true, force: true });
    };

    const res = await ctx.app.inject({ method: 'GET', url: '/download/mac' });
    expect(res.statusCode).toBe(503);
  });

  it('does not require authentication', async () => {
    const updatesDir = await createUpdatesFixture({
      mac: MAC_MANIFEST,
      files: ['QuickTalk-2.2.0-arm64.dmg']
    });
    const ctx = await createTestContext({ updatesDir });
    cleanup = async () => {
      await ctx.close();
      await rm(updatesDir, { recursive: true, force: true });
    };

    const res = await ctx.app.inject({ method: 'GET', url: '/download/mac' });
    expect(res.statusCode).toBe(302);
  });
});
