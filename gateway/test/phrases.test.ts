import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { authHeader, createTestContext, type TestContext } from './helpers.js';

describe('phrase CRUD and s2twp conversion', () => {
  let ctx: TestContext;
  let token: string;
  let folderId: string;

  beforeEach(async () => {
    ctx = await createTestContext();
    const user = await ctx.addUser({ username: 'alice', root: 'alice' });
    const login = await ctx.login({ username: 'alice', password: user.password, deviceId: 'device-alice' });
    token = (login.json() as { access_token: string }).access_token;
    const folder = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/phrase-folders',
      headers: authHeader(token),
      payload: { name: '售前' }
    });
    expect(folder.statusCode).toBe(201);
    folderId = (folder.json() as { id: string }).id;
  });

  afterEach(async () => {
    await ctx.close();
  });

  it('converts to Taiwan traditional and searches by simplified query', async () => {
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/phrases',
      headers: authHeader(token),
      payload: {
        title: '视频软件',
        content: '这个视频软件很好用，支持视频通话。',
        folder_id: folderId,
        tags: ['软件', '视频']
      }
    });
    expect(created.statusCode).toBe(201);
    const phrase = created.json() as {
      id: string;
      title: string;
      content: string;
      folder_name: string;
      tags: string[];
    };
    expect(phrase.title).toBe('影片軟體');
    expect(phrase.content).toContain('影片');
    expect(phrase.folder_name).toBe('售前');
    expect(phrase.tags).toEqual(expect.arrayContaining(['軟體', '影片']));

    const search = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/phrases?q=${encodeURIComponent('视频软件')}`,
      headers: authHeader(token)
    });
    expect(search.statusCode).toBe(200);
    expect((search.json() as { total: number }).total).toBe(1);

    const byFolder = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/phrases?folder_id=${folderId}`,
      headers: authHeader(token)
    });
    expect((byFolder.json() as { total: number }).total).toBe(1);
  });

  it('updates, favorites, counts use and soft deletes', async () => {
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/phrases',
      headers: authHeader(token),
      payload: { title: '物流', content: '明天发货。', folder_id: folderId, tags: ['物流'] }
    });
    const id = (created.json() as { id: string }).id;

    const updated = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/phrases/${id}`,
      headers: authHeader(token),
      payload: { is_favorite: true, tags: ['售后'] }
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json()).toMatchObject({ is_favorite: true, tags: ['售後'] });

    const used = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/phrases/${id}/use`,
      headers: authHeader(token)
    });
    expect(used.statusCode).toBe(200);
    expect(used.json()).toMatchObject({ use_count: 1 });

    const deleted = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/phrases/${id}`,
      headers: authHeader(token)
    });
    expect(deleted.statusCode).toBe(204);

    const list = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/phrases',
      headers: authHeader(token)
    });
    expect((list.json() as { total: number }).total).toBe(0);
  });

  it('isolates phrases by owner and enforces unique folders', async () => {
    const other = await ctx.addUser({ username: 'bob' });
    const bobLogin = await ctx.login({ username: 'bob', password: other.password, deviceId: 'device-bob' });
    const bobToken = (bobLogin.json() as { access_token: string }).access_token;

    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/phrases',
      headers: authHeader(token),
      payload: { title: '价格', content: '价格是 100 元。' }
    });
    const id = (created.json() as { id: string }).id;

    const bobList = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/phrases',
      headers: authHeader(bobToken)
    });
    expect((bobList.json() as { total: number }).total).toBe(0);

    const bobUpdate = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/phrases/${id}`,
      headers: authHeader(bobToken),
      payload: { title: '被改掉' }
    });
    expect(bobUpdate.statusCode).toBe(404);

    const duplicate = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/phrase-folders',
      headers: authHeader(token),
      payload: { name: '售前' }
    });
    expect(duplicate.statusCode).toBe(409);
  });

  it('supports nested folders, scoped name uniqueness and depth limits', async () => {
    const child = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/phrase-folders',
      headers: authHeader(token),
      payload: { name: '价格', parent_id: folderId }
    });
    expect(child.statusCode).toBe(201);
    const childId = (child.json() as { id: string; parent_id: string }).id;
    expect((child.json() as { parent_id: string }).parent_id).toBe(folderId);

    const duplicateSibling = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/phrase-folders',
      headers: authHeader(token),
      payload: { name: '价格', parent_id: folderId }
    });
    expect(duplicateSibling.statusCode).toBe(409);

    const rootSameName = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/phrase-folders',
      headers: authHeader(token),
      payload: { name: '价格' }
    });
    expect(rootSameName.statusCode).toBe(201);
    expect((rootSameName.json() as { parent_id: string | null }).parent_id).toBeNull();

    const other = await ctx.addUser({ username: 'carol' });
    const carolLogin = await ctx.login({ username: 'carol', password: other.password, deviceId: 'device-carol' });
    const carolToken = (carolLogin.json() as { access_token: string }).access_token;
    const foreignParent = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/phrase-folders',
      headers: authHeader(carolToken),
      payload: { name: '越权', parent_id: childId }
    });
    expect(foreignParent.statusCode).toBe(400);

    let parentId = childId;
    for (let depth = 3; depth <= 6; depth += 1) {
      const nested = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/phrase-folders',
        headers: authHeader(token),
        payload: { name: `层级${depth}`, parent_id: parentId }
      });
      expect(nested.statusCode).toBe(201);
      parentId = (nested.json() as { id: string }).id;
    }
    const tooDeep = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/phrase-folders',
      headers: authHeader(token),
      payload: { name: '层级7', parent_id: parentId }
    });
    expect(tooDeep.statusCode).toBe(400);

    const removedParent = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/phrase-folders/${folderId}`,
      headers: authHeader(token)
    });
    expect(removedParent.statusCode).toBe(204);
    const list = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/phrase-folders',
      headers: authHeader(token)
    });
    const folders = (list.json() as {
      folders: Array<{ id: string; parent_id: string | null }>;
    }).folders;
    expect(folders.find((folder) => folder.id === childId)?.parent_id).toBeNull();
  });
});
