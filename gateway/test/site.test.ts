import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestContext } from './helpers.js';

// 内网官网由网关在根路径静态托管；/api、/admin、/updates 的行为必须保持不变。
describe('intranet site', () => {
  let cleanup: (() => Promise<void>) | null = null;

  afterEach(async () => {
    if (cleanup) await cleanup();
    cleanup = null;
  });

  it('serves the landing page at root and its static assets', async () => {
    const siteDir = await mkdtemp(path.join(os.tmpdir(), 'quicktalk-site-'));
    await writeFile(path.join(siteDir, 'index.html'), '<!doctype html><title>site-marker</title>');
    await mkdir(path.join(siteDir, 'assets'));
    await writeFile(path.join(siteDir, 'assets', 'app.css'), 'body { color: #0f172a; }');
    const ctx = await createTestContext({ siteDistPath: siteDir });
    cleanup = async () => {
      await ctx.close();
      await rm(siteDir, { recursive: true, force: true });
    };

    const page = await ctx.app.inject({ method: 'GET', url: '/' });
    expect(page.statusCode).toBe(200);
    expect(page.headers['content-type']).toContain('text/html');
    expect(page.body).toContain('site-marker');

    const css = await ctx.app.inject({ method: 'GET', url: '/assets/app.css' });
    expect(css.statusCode).toBe(200);
    expect(css.headers['content-type']).toContain('text/css');
    expect(css.body).toContain('color');
  });

  it('does not swallow unknown paths as the landing page', async () => {
    const siteDir = await mkdtemp(path.join(os.tmpdir(), 'quicktalk-site-'));
    await writeFile(path.join(siteDir, 'index.html'), '<!doctype html><title>site-marker</title>');
    const ctx = await createTestContext({ siteDistPath: siteDir });
    cleanup = async () => {
      await ctx.close();
      await rm(siteDir, { recursive: true, force: true });
    };

    const missing = await ctx.app.inject({ method: 'GET', url: '/no-such-page' });
    expect(missing.statusCode).toBe(404);
    expect(missing.body).not.toContain('site-marker');

    const apiMissing = await ctx.app.inject({ method: 'GET', url: '/api/v1/no-such-route' });
    expect(apiMissing.statusCode).toBe(404);
    expect(apiMissing.headers['content-type']).toContain('application/json');
    expect(apiMissing.body).not.toContain('site-marker');
  });

  it('returns 404 at root when the site directory is not configured', async () => {
    const ctx = await createTestContext();
    cleanup = () => ctx.close();

    const res = await ctx.app.inject({ method: 'GET', url: '/' });
    expect(res.statusCode).toBe(404);
  });

  it('keeps the admin SPA working when the site is also configured', async () => {
    const siteDir = await mkdtemp(path.join(os.tmpdir(), 'quicktalk-site-'));
    const adminDir = await mkdtemp(path.join(os.tmpdir(), 'quicktalk-admin-'));
    await writeFile(path.join(siteDir, 'index.html'), '<!doctype html><title>site-marker</title>');
    await writeFile(path.join(adminDir, 'index.html'), '<!doctype html><title>admin-marker</title>');
    const ctx = await createTestContext({ siteDistPath: siteDir, adminDistPath: adminDir });
    cleanup = async () => {
      await ctx.close();
      await rm(siteDir, { recursive: true, force: true });
      await rm(adminDir, { recursive: true, force: true });
    };

    const root = await ctx.app.inject({ method: 'GET', url: '/' });
    expect(root.statusCode).toBe(200);
    expect(root.body).toContain('site-marker');

    const admin = await ctx.app.inject({ method: 'GET', url: '/admin/' });
    expect(admin.statusCode).toBe(200);
    expect(admin.body).toContain('admin-marker');

    const adminSpa = await ctx.app.inject({ method: 'GET', url: '/admin/users' });
    expect(adminSpa.statusCode).toBe(200);
    expect(adminSpa.body).toContain('admin-marker');

    const adminRedirect = await ctx.app.inject({ method: 'GET', url: '/admin' });
    expect(adminRedirect.statusCode).toBe(302);
    expect(adminRedirect.headers.location).toBe('/admin/');
  });
});
