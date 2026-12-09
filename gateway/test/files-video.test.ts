import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import FormData from 'form-data';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { files } from '../src/db/schema.js';
import { authHeader, createTestContext, type TestContext } from './helpers.js';

const execFileAsync = promisify(execFile);
const ffmpegReady = await execFileAsync('ffmpeg', ['-version'])
  .then(() => true)
  .catch(() => false);

async function uploadVideo(ctx: TestContext, token: string, buffer: Buffer, filename: string) {
  const form = new FormData();
  form.append('file', buffer, { filename, contentType: 'video/mp4' });
  return ctx.app.inject({
    method: 'POST',
    url: '/api/v1/files/upload',
    headers: { ...authHeader(token), ...form.getHeaders() },
    payload: form
  });
}

describe.skipIf(!ffmpegReady)('video thumbnails', () => {
  let ctx: TestContext;
  let token: string;
  let video: Buffer;

  beforeEach(async () => {
    ctx = await createTestContext();
    const alice = await ctx.addUser({ username: 'alice', root: 'alice' });
    const login = await ctx.login({
      username: 'alice',
      password: alice.password,
      deviceId: 'device-alice'
    });
    token = (login.json() as { access_token: string }).access_token;

    const source = path.join(ctx.dir, 'clip.mp4');
    await execFileAsync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=blue:s=64x48:d=1:r=10',
      '-pix_fmt',
      'yuv420p',
      '-c:v',
      'libx264',
      '-movflags',
      '+faststart',
      '-y',
      source
    ]);
    video = await readFile(source);
  });

  afterEach(async () => {
    await ctx.close();
  });

  it('generates a jpeg cover and records video metadata', async () => {
    const uploaded = await uploadVideo(ctx, token, video, '商品视频.mp4');
    expect(uploaded.statusCode).toBe(201);
    const file = uploaded.json() as { id: string; kind: string; thumb_status: string };
    expect(file).toMatchObject({ kind: 'video', thumb_status: 'pending' });

    const thumb = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/files/${file.id}/thumb`,
      headers: authHeader(token)
    });
    expect(thumb.statusCode).toBe(200);
    expect(thumb.headers['content-type']).toContain('image/jpeg');
    expect(thumb.rawPayload.length).toBeGreaterThan(100);
    expect(thumb.rawPayload[0]).toBe(0xff);
    expect(thumb.rawPayload[1]).toBe(0xd8);

    const row = ctx.client.db.select().from(files).where(eq(files.id, file.id)).get();
    expect(row).toMatchObject({ thumbStatus: 'ready', width: 64, height: 48 });
    expect(row?.durationMs).toBeGreaterThan(500);
    expect(row?.durationMs).toBeLessThan(2000);
  });

  it('keeps the cover after moving the video', async () => {
    const uploaded = await uploadVideo(ctx, token, video, '待移动.mp4');
    const file = uploaded.json() as { id: string };

    const first = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/files/${file.id}/thumb`,
      headers: authHeader(token)
    });
    expect(first.statusCode).toBe(200);

    const moved = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/files/${file.id}`,
      headers: authHeader(token),
      payload: { name: '已移动.mp4' }
    });
    expect(moved.statusCode).toBe(200);

    const second = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/files/${file.id}/thumb`,
      headers: authHeader(token)
    });
    expect(second.statusCode).toBe(200);
    expect(second.rawPayload.equals(first.rawPayload)).toBe(true);
  });

  it('marks the cover as failed for a corrupt video', async () => {
    const uploaded = await uploadVideo(ctx, token, Buffer.from('not a video'), '坏文件.mp4');
    const file = uploaded.json() as { id: string };

    const thumb = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/files/${file.id}/thumb`,
      headers: authHeader(token)
    });
    expect(thumb.statusCode).toBe(422);
    expect(thumb.json()).toMatchObject({ code: 'VIDEO_PROBE_FAILED' });

    const row = ctx.client.db.select().from(files).where(eq(files.id, file.id)).get();
    expect(row?.thumbStatus).toBe('failed');
  });
});
