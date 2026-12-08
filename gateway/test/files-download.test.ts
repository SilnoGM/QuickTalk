import { randomUUID } from 'node:crypto';
import FormData from 'form-data';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { authHeader, createTestContext, type TestContext } from './helpers.js';

function uploadForm(buffer: Buffer, filename: string, contentType: string) {
  const form = new FormData();
  form.append('file', buffer, { filename, contentType });
  return form;
}

async function upload(
  ctx: TestContext,
  token: string,
  buffer: Buffer,
  filename: string,
  contentType: string
) {
  const form = uploadForm(buffer, filename, contentType);
  return ctx.app.inject({
    method: 'POST',
    url: '/api/v1/files/upload',
    headers: { ...authHeader(token), ...form.getHeaders() },
    payload: form
  });
}

describe('original file download', () => {
  let ctx: TestContext;
  let token: string;
  let otherToken: string;
  let png: Buffer;

  beforeEach(async () => {
    ctx = await createTestContext();
    const alice = await ctx.addUser({ username: 'alice', root: 'alice' });
    const bob = await ctx.addUser({ username: 'bob', root: 'bob' });
    const aliceLogin = await ctx.login({
      username: 'alice',
      password: alice.password,
      deviceId: 'device-alice'
    });
    token = (aliceLogin.json() as { access_token: string }).access_token;
    const bobLogin = await ctx.login({
      username: 'bob',
      password: bob.password,
      deviceId: 'device-bob'
    });
    otherToken = (bobLogin.json() as { access_token: string }).access_token;
    png = await sharp({
      create: { width: 8, height: 6, channels: 4, background: { r: 37, g: 99, b: 235, alpha: 0.5 } }
    })
      .png()
      .toBuffer();
  });

  afterEach(async () => {
    await ctx.close();
  });

  it('returns original bytes and file headers', async () => {
    const uploaded = await upload(ctx, token, png, '原图 1.png', 'image/png');
    expect(uploaded.statusCode).toBe(201);
    const file = uploaded.json() as { id: string; size_bytes: number };

    const download = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/files/${file.id}/download`,
      headers: authHeader(token)
    });

    expect(download.statusCode).toBe(200);
    expect(download.headers['content-type']).toBe('image/png');
    expect(download.headers['content-length']).toBe(String(file.size_bytes));
    expect(download.headers['content-disposition']).toContain(
      `filename*=UTF-8''${encodeURIComponent('原图 1.png')}`
    );
    expect(download.rawPayload.equals(png)).toBe(true);
  });

  it('downloads non-image files unchanged', async () => {
    const text = Buffer.from('hello 话术\n', 'utf8');
    const uploaded = await upload(ctx, token, text, '话术.txt', 'text/plain');
    expect(uploaded.statusCode).toBe(201);
    const file = uploaded.json() as { id: string };

    const download = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/files/${file.id}/download`,
      headers: authHeader(token)
    });

    expect(download.statusCode).toBe(200);
    expect(download.headers['content-type']).toBe('text/plain; charset=utf-8');
    expect(download.rawPayload.equals(text)).toBe(true);
  });

  it('hides files owned by another user', async () => {
    const uploaded = await upload(ctx, token, png, 'private.png', 'image/png');
    const file = uploaded.json() as { id: string };

    const download = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/files/${file.id}/download`,
      headers: authHeader(otherToken)
    });

    expect(download.statusCode).toBe(404);
    expect(download.json()).toMatchObject({ code: 'NOT_FOUND' });
  });

  it('returns 404 for unknown ids', async () => {
    const download = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/files/${randomUUID()}/download`,
      headers: authHeader(token)
    });
    expect(download.statusCode).toBe(404);
  });
});
