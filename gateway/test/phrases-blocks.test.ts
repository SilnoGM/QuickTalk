import { promises as fs } from 'node:fs';
import path from 'node:path';
import FormData from 'form-data';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { authHeader, createTestContext, type TestContext } from './helpers.js';

function uploadForm(buffer: Buffer, filename: string, contentType = 'image/png') {
  const form = new FormData();
  form.append('file', buffer, { filename, contentType });
  return form;
}

async function uploadFile(
  ctx: TestContext,
  token: string,
  buffer: Buffer,
  filename: string,
  contentType = 'image/png'
) {
  const form = uploadForm(buffer, filename, contentType);
  return ctx.app.inject({
    method: 'POST',
    url: '/api/v1/files/upload',
    headers: { ...authHeader(token), ...form.getHeaders() },
    payload: form
  });
}

async function uploadPhraseImage(
  ctx: TestContext,
  token: string,
  hint: string,
  buffer: Buffer,
  filename: string,
  contentType = 'image/png'
) {
  const form = uploadForm(buffer, filename, contentType);
  return ctx.app.inject({
    method: 'POST',
    url: `/api/v1/phrases/images?hint=${encodeURIComponent(hint)}`,
    headers: { ...authHeader(token), ...form.getHeaders() },
    payload: form
  });
}

type BlockDto =
  | { type: 'text'; text: string }
  | {
      type: 'image';
      file_id: string;
      name: string;
      version: string | null;
      thumb_status: string;
      missing: boolean;
    };

type PhraseDto = {
  id: string;
  title: string;
  content: string;
  blocks: BlockDto[] | null;
};

describe('phrase blocks and phrase image upload', () => {
  let ctx: TestContext;
  let token: string;
  let png: Buffer;

  beforeEach(async () => {
    ctx = await createTestContext();
    const user = await ctx.addUser({ username: 'alice', root: 'alice' });
    const login = await ctx.login({
      username: 'alice',
      password: user.password,
      deviceId: 'device-alice'
    });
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

  async function createImageFile() {
    const uploaded = await uploadFile(ctx, token, png, 'pic.png');
    expect(uploaded.statusCode).toBe(201);
    return uploaded.json() as { id: string; name: string };
  }

  it('creates mixed blocks, converts text and derives content', async () => {
    const image = await createImageFile();
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/phrases',
      headers: authHeader(token),
      payload: {
        title: '视频软件',
        blocks: [
          { type: 'text', text: '这个视频软件很好用。' },
          { type: 'image', file_id: image.id },
          { type: 'text', text: '支持视频通话。' }
        ],
        tags: ['软件']
      }
    });

    expect(created.statusCode).toBe(201);
    const phrase = created.json() as PhraseDto;
    expect(phrase.title).toBe('影片軟體');
    expect(phrase.content).toContain('影片');
    expect(phrase.content).toBe('這個影片軟體很好用。\n支援視訊通話。');
    expect(phrase.blocks).toHaveLength(3);
    expect(phrase.blocks?.[0]).toMatchObject({ type: 'text', text: '這個影片軟體很好用。' });
    expect(phrase.blocks?.[1]).toMatchObject({
      type: 'image',
      file_id: image.id,
      name: 'pic.png',
      missing: false
    });
    expect(phrase.blocks?.[2]).toMatchObject({ type: 'text', text: '支援視訊通話。' });

    const search = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/phrases?q=${encodeURIComponent('视频软件')}`,
      headers: authHeader(token)
    });
    expect(search.statusCode).toBe(200);
    expect((search.json() as { total: number }).total).toBe(1);
  });

  it('allows an image-only phrase and keeps content empty', async () => {
    const image = await createImageFile();
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/phrases',
      headers: authHeader(token),
      payload: {
        title: '只有图片',
        blocks: [{ type: 'image', file_id: image.id }]
      }
    });

    expect(created.statusCode).toBe(201);
    const phrase = created.json() as PhraseDto;
    expect(phrase.content).toBe('');
    expect(phrase.blocks).toHaveLength(1);
    expect(phrase.blocks?.[0]).toMatchObject({ type: 'image', file_id: image.id, missing: false });
  });

  it('rejects foreign, non-image and deleted image references', async () => {
    const bob = await ctx.addUser({ username: 'bob', root: 'bob' });
    const bobLogin = await ctx.login({
      username: 'bob',
      password: bob.password,
      deviceId: 'device-bob'
    });
    const bobToken = (bobLogin.json() as { access_token: string }).access_token;
    const bobImageForm = uploadForm(png, 'bob.png');
    const bobImage = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/files/upload',
      headers: { ...authHeader(bobToken), ...bobImageForm.getHeaders() },
      payload: bobImageForm
    });
    expect(bobImage.statusCode).toBe(201);
    const bobImageId = (bobImage.json() as { id: string }).id;

    const foreign = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/phrases',
      headers: authHeader(token),
      payload: {
        title: '越权配图',
        blocks: [{ type: 'image', file_id: bobImageId }]
      }
    });
    expect(foreign.statusCode).toBe(400);
    expect((foreign.json() as { code: string }).code).toBe('IMAGE_NOT_FOUND');

    const textFile = await uploadFile(ctx, token, Buffer.from('not an image'), 'note.txt', 'text/plain');
    expect(textFile.statusCode).toBe(201);
    const notImage = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/phrases',
      headers: authHeader(token),
      payload: {
        title: '非图片',
        blocks: [{ type: 'image', file_id: (textFile.json() as { id: string }).id }]
      }
    });
    expect(notImage.statusCode).toBe(400);
    expect((notImage.json() as { code: string }).code).toBe('IMAGE_REQUIRED');

    const image = await createImageFile();
    const removed = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/files/${image.id}`,
      headers: authHeader(token)
    });
    expect(removed.statusCode).toBe(204);
    const deleted = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/phrases',
      headers: authHeader(token),
      payload: {
        title: '已删除配图',
        blocks: [{ type: 'image', file_id: image.id }]
      }
    });
    expect(deleted.statusCode).toBe(400);
    expect((deleted.json() as { code: string }).code).toBe('IMAGE_NOT_FOUND');
  });

  it('rejects legacy content-only updates of a mixed phrase', async () => {
    const image = await createImageFile();
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/phrases',
      headers: authHeader(token),
      payload: {
        title: '混排',
        blocks: [{ type: 'text', text: '旧文字' }, { type: 'image', file_id: image.id }]
      }
    });
    const id = (created.json() as { id: string }).id;

    const legacyUpdate = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/phrases/${id}`,
      headers: authHeader(token),
      payload: { content: '新文字' }
    });
    expect(legacyUpdate.statusCode).toBe(409);
    expect((legacyUpdate.json() as { code: string }).code).toBe('BLOCKS_REQUIRED');

    const updated = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/phrases/${id}`,
      headers: authHeader(token),
      payload: {
        blocks: [
          { type: 'text', text: '新文字' },
          { type: 'image', file_id: image.id }
        ]
      }
    });
    expect(updated.statusCode).toBe(200);
    const phrase = updated.json() as PhraseDto;
    expect(phrase.content).toBe('新文字');
    expect(phrase.blocks).toHaveLength(2);

    const textOnly = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/phrases',
      headers: authHeader(token),
      payload: { title: '纯文字', content: '旧文字' }
    });
    const textId = (textOnly.json() as { id: string }).id;
    const textUpdate = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/phrases/${textId}`,
      headers: authHeader(token),
      payload: { content: '纯文字新内容' }
    });
    expect(textUpdate.statusCode).toBe(200);
  });

  it('marks a deleted referenced image as missing in list', async () => {
    const image = await createImageFile();
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/phrases',
      headers: authHeader(token),
      payload: {
        title: '配图失效',
        blocks: [{ type: 'text', text: '文字' }, { type: 'image', file_id: image.id }]
      }
    });
    expect(created.statusCode).toBe(201);

    const removed = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/files/${image.id}`,
      headers: authHeader(token)
    });
    expect(removed.statusCode).toBe(204);

    const list = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/phrases',
      headers: authHeader(token)
    });
    expect(list.statusCode).toBe(200);
    const phrase = (list.json() as { phrases: PhraseDto[] }).phrases[0]!;
    expect(phrase.blocks?.[1]).toMatchObject({
      type: 'image',
      file_id: image.id,
      name: 'pic.png',
      missing: true
    });
  });

  it('rejects more than nine images', async () => {
    const image = await createImageFile();
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/phrases',
      headers: authHeader(token),
      payload: {
        title: '图片太多',
        blocks: Array.from({ length: 10 }, () => ({
          type: 'image' as const,
          file_id: image.id
        }))
      }
    });
    expect(created.statusCode).toBe(400);
  });

  it('uploads phrase images into a sanitized folder and dedupes names', async () => {
    const first = await uploadPhraseImage(ctx, token, '这个视频软件', png, '款式.png');
    expect(first.statusCode).toBe(201);
    const firstFile = first.json() as { id: string; name: string; path: string; kind: string };
    expect(firstFile).toMatchObject({
      name: '款式.png',
      path: '话术配图/這個影片軟體/款式.png',
      kind: 'image'
    });

    const second = await uploadPhraseImage(ctx, token, '这个视频软件', png, '款式.png');
    expect(second.statusCode).toBe(201);
    expect((second.json() as { name: string }).name).toBe('款式-2.png');

    const folderPath = path.join(ctx.usersRoot, 'alice', '话术配图', '這個影片軟體');
    const entries = await fs.readdir(folderPath);
    expect(entries).toEqual(expect.arrayContaining(['款式.png', '款式-2.png']));

    const invalid = await uploadPhraseImage(
      ctx,
      token,
      '这个视频软件',
      Buffer.from('not an image'),
      'note.txt',
      'text/plain'
    );
    expect(invalid.statusCode).toBe(415);
  });
});
