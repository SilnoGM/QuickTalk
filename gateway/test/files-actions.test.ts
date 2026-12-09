import { promises as fs } from 'node:fs';
import path from 'node:path';
import FormData from 'form-data';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { auditLogs, files } from '../src/db/schema.js';
import { authHeader, createTestContext, type TestContext } from './helpers.js';

function uploadForm(buffer: Buffer, filename: string, contentType = 'image/png') {
  const form = new FormData();
  form.append('file', buffer, { filename, contentType });
  return form;
}

async function upload(
  ctx: TestContext,
  token: string,
  form: FormData,
  directory = ''
) {
  return ctx.app.inject({
    method: 'POST',
    url: `/api/v1/files/upload?path=${encodeURIComponent(directory)}`,
    headers: { ...authHeader(token), ...form.getHeaders() },
    payload: form
  });
}

describe('file index, thumbnail and actions', () => {
  let ctx: TestContext;
  let token: string;
  let png: Buffer;

  beforeEach(async () => {
    ctx = await createTestContext();
    const user = await ctx.addUser({ username: 'alice', root: 'alice' });
    await fs.mkdir(path.join(ctx.usersRoot, 'alice', '归档'), { recursive: true });
    const login = await ctx.login({ username: 'alice', password: user.password, deviceId: 'device-alice' });
    token = (login.json() as { access_token: string }).access_token;
    png = await sharp({
      create: { width: 8, height: 6, channels: 3, background: { r: 37, g: 99, b: 235 } }
    })
      .png()
      .toBuffer();
  });

  afterEach(async () => {
    await ctx.close();
  });

  it('uploads, indexes, generates a thumbnail and soft deletes', async () => {
    const uploaded = await upload(ctx, token, uploadForm(png, 'pic.png'));
    expect(uploaded.statusCode).toBe(201);
    const file = uploaded.json() as { id: string; name: string; kind: string; thumb_status: string };
    expect(file).toMatchObject({ name: 'pic.png', kind: 'image', thumb_status: 'pending' });

    const list = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/files',
      headers: authHeader(token)
    });
    expect(list.statusCode).toBe(200);
    expect((list.json() as { files: Array<{ id: string }> }).files.map((item) => item.id)).toContain(file.id);

    const usage = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/files/usage',
      headers: authHeader(token)
    });
    expect(usage.statusCode).toBe(200);
    const usageBody = usage.json() as {
      quota_bytes: number;
      used_bytes: number;
      remaining_bytes: number;
    };
    expect(usageBody.quota_bytes).toBeGreaterThan(0);
    expect(usageBody.used_bytes).toBeGreaterThanOrEqual(png.length);
    expect(usageBody.remaining_bytes).toBe(usageBody.quota_bytes - usageBody.used_bytes);

    const thumb = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/files/${file.id}/thumb`,
      headers: authHeader(token)
    });
    expect(thumb.statusCode).toBe(200);
    expect(thumb.headers['content-type']).toContain('image/jpeg');
    expect(thumb.rawPayload.length).toBeGreaterThan(100);

    const thumbRow = ctx.client.db.select().from(files).where(eq(files.id, file.id)).get();
    expect(thumbRow).toMatchObject({ thumbStatus: 'ready', width: 8, height: 6 });

    const listedAfterThumb = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/files',
      headers: authHeader(token)
    });
    expect(listedAfterThumb.statusCode).toBe(200);
    expect(
      (
        listedAfterThumb.json() as {
          files: Array<{ id: string; width: number; height: number }>;
        }
      ).files.find((item) => item.id === file.id)
    ).toMatchObject({ width: 8, height: 6 });

    const preview = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/files/${file.id}/preview`,
      headers: authHeader(token)
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.headers['content-type']).toContain('image/jpeg');
    expect(preview.rawPayload.length).toBeGreaterThan(100);

    const content = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/files/${file.id}/content`,
      headers: authHeader(token)
    });
    expect(content.statusCode).toBe(200);
    expect(content.headers['content-type']).toContain('image/jpeg');

    const used = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/files/${file.id}/use`,
      headers: authHeader(token)
    });
    expect(used.statusCode).toBe(200);
    expect(used.json()).toMatchObject({ use_count: 1 });
    expect((used.json() as { last_used_at: string }).last_used_at).toBeTruthy();

    const usedAgain = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/files/${file.id}/use`,
      headers: authHeader(token)
    });
    expect(usedAgain.json()).toMatchObject({ use_count: 2 });

    const other = await ctx.addUser({ username: 'mallory', root: 'mallory' });
    const otherLogin = await ctx.login({
      username: 'mallory',
      password: other.password,
      deviceId: 'device-mallory'
    });
    const otherToken = (otherLogin.json() as { access_token: string }).access_token;
    const forbiddenThumb = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/files/${file.id}/thumb`,
      headers: authHeader(otherToken)
    });
    expect(forbiddenThumb.statusCode).toBe(404);
    const forbiddenPreview = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/files/${file.id}/preview`,
      headers: authHeader(otherToken)
    });
    expect(forbiddenPreview.statusCode).toBe(404);
    const forbiddenUse = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/files/${file.id}/use`,
      headers: authHeader(otherToken)
    });
    expect(forbiddenUse.statusCode).toBe(404);

    const deleted = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/files/${file.id}`,
      headers: authHeader(token)
    });
    expect(deleted.statusCode).toBe(204);

    const deletedRow = ctx.client.db.select().from(files).where(eq(files.id, file.id)).get();
    expect(deletedRow?.deletedAt).toBeTruthy();
    expect((await fs.readdir(path.join(ctx.usersRoot, 'alice', '.quicktalk-trash'))).length).toBe(1);

    const after = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/files',
      headers: authHeader(token)
    });
    expect((after.json() as { files: unknown[] }).files).toHaveLength(0);

    const actions = ctx.client.db.select().from(auditLogs).all().map((row) => row.action);
    expect(actions).toContain('upload');
    expect(actions).toContain('delete');
  });

  it('moves a file and keeps the thumbnail valid', async () => {
    const uploaded = await upload(ctx, token, uploadForm(png, 'move.png'));
    const file = uploaded.json() as { id: string };
    const thumb = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/files/${file.id}/thumb`,
      headers: authHeader(token)
    });
    expect(thumb.statusCode).toBe(200);

    const moved = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/files/${file.id}`,
      headers: authHeader(token),
      payload: { name: 'moved.png', path: '归档' }
    });
    expect(moved.statusCode).toBe(200);
    expect(moved.json()).toMatchObject({ name: 'moved.png', path: '归档/moved.png' });

    const inFolder = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/files?path=${encodeURIComponent('归档')}`,
      headers: authHeader(token)
    });
    expect((inFolder.json() as { files: Array<{ name: string }> }).files.map((row) => row.name)).toEqual([
      'moved.png'
    ]);

    const thumbAfter = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/files/${file.id}/thumb`,
      headers: authHeader(token)
    });
    expect(thumbAfter.statusCode).toBe(200);
  });

  it('locks the extension when renaming', async () => {
    const uploaded = await upload(ctx, token, uploadForm(png, 'lock.png'));
    const file = uploaded.json() as { id: string };

    const changedExt = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/files/${file.id}`,
      headers: authHeader(token),
      payload: { name: 'lock.mp4' }
    });
    expect(changedExt.statusCode).toBe(400);
    expect(changedExt.json()).toMatchObject({ code: 'EXTENSION_LOCKED' });

    const removedExt = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/files/${file.id}`,
      headers: authHeader(token),
      payload: { name: 'lock' }
    });
    expect(removedExt.statusCode).toBe(400);
    expect(removedExt.json()).toMatchObject({ code: 'EXTENSION_LOCKED' });

    const renamed = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/files/${file.id}`,
      headers: authHeader(token),
      payload: { name: 'renamed.png' }
    });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json()).toMatchObject({ name: 'renamed.png' });

    // 已有非上传白名单文件只要扩展名不变，也应允许重命名。
    await fs.writeFile(path.join(ctx.usersRoot, 'alice', 'archive.zip'), 'zip-bytes');
    const listed = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/files',
      headers: authHeader(token)
    });
    const archive = (listed.json() as { files: Array<{ id: string; name: string }> }).files.find(
      (row) => row.name === 'archive.zip'
    );
    expect(archive).toBeTruthy();
    if (!archive) throw new Error('archive.zip was not indexed');

    const renamedArchive = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/files/${archive.id}`,
      headers: authHeader(token),
      payload: { name: 'renamed.zip' }
    });
    expect(renamedArchive.statusCode).toBe(200);
    expect(renamedArchive.json()).toMatchObject({ name: 'renamed.zip' });
  });

  it('rejects unsupported names, duplicate paths and over-quota uploads', async () => {
    const unsupported = await upload(ctx, token, uploadForm(png, 'evil.exe'));
    expect(unsupported.statusCode).toBe(415);

    // multipart 解析器会去掉路径，只保留文件名；不能落成 ../evil.png。
    const traversal = await upload(ctx, token, uploadForm(png, '../evil.png'));
    expect(traversal.statusCode).toBe(201);
    expect(traversal.json()).toMatchObject({ name: 'evil.png' });
    await expect(fs.access(path.join(ctx.usersRoot, 'alice', 'evil.png'))).resolves.toBeUndefined();

    expect((await upload(ctx, token, uploadForm(png, 'same.png'))).statusCode).toBe(201);
    const duplicate = await upload(ctx, token, uploadForm(png, 'same.png'));
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json()).toMatchObject({ code: 'CONFLICT' });

    const small = await ctx.addUser({ username: 'bob', root: 'bob', quotaBytes: 10 });
    const bobLogin = await ctx.login({ username: 'bob', password: small.password, deviceId: 'device-bob' });
    const bobToken = (bobLogin.json() as { access_token: string }).access_token;
    const tooLarge = await upload(ctx, bobToken, uploadForm(png, 'over.png'));
    expect(tooLarge.statusCode).toBe(413);
    expect(tooLarge.json()).toMatchObject({ code: 'QUOTA_EXCEEDED' });
  });

  it('creates, renames and deletes empty folders', async () => {
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/folders',
      headers: authHeader(token),
      payload: { name: '相册' }
    });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ name: '相册', path: '相册' });

    const uploaded = await upload(ctx, token, uploadForm(png, 'in-folder.png'), '相册');
    expect(uploaded.statusCode).toBe(201);

    const renamed = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/v1/folders',
      headers: authHeader(token),
      payload: { path: '相册', name: '图片' }
    });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json()).toMatchObject({ name: '图片', path: '图片' });

    const inRenamed = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/files?path=${encodeURIComponent('图片')}`,
      headers: authHeader(token)
    });
    expect((inRenamed.json() as { files: Array<{ name: string }> }).files.map((row) => row.name)).toContain(
      'in-folder.png'
    );

    const nonEmpty = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/folders?path=${encodeURIComponent('图片')}`,
      headers: authHeader(token)
    });
    expect(nonEmpty.statusCode).toBe(409);
    expect(nonEmpty.json()).toMatchObject({ code: 'FOLDER_NOT_EMPTY' });

    const empty = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/folders',
      headers: authHeader(token),
      payload: { name: '临时' }
    });
    expect(empty.statusCode).toBe(201);

    const deleted = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/folders?path=${encodeURIComponent('临时')}`,
      headers: authHeader(token)
    });
    expect(deleted.statusCode).toBe(204);

    const list = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/files',
      headers: authHeader(token)
    });
    expect((list.json() as { folders: Array<{ name: string }> }).folders.map((row) => row.name)).not.toContain(
      '临时'
    );

    const invalid = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/folders',
      headers: authHeader(token),
      payload: { name: '../evil' }
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json()).toMatchObject({ code: 'INVALID_FILENAME' });
  });

  it('marks externally deleted files as gone', async () => {
    const filePath = path.join(ctx.usersRoot, 'alice', 'outside.txt');
    await fs.writeFile(filePath, 'hello', 'utf8');

    const first = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/files',
      headers: authHeader(token)
    });
    expect((first.json() as { files: Array<{ name: string }> }).files.map((row) => row.name)).toContain(
      'outside.txt'
    );

    await fs.rm(filePath);
    const second = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/files',
      headers: authHeader(token)
    });
    expect((second.json() as { files: Array<{ name: string }> }).files.map((row) => row.name)).not.toContain(
      'outside.txt'
    );
  });
});
