import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createTestContext } from './helpers.js';

// 版本号只以 package.json 为准，避免接口里手写常量随发布漂移。
const packageVersion = (
  JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')) as {
    version: string;
  }
).version;

describe('gateway version reporting', () => {
  it('reports the package.json version from /health', async () => {
    const ctx = await createTestContext();
    try {
      const res = await ctx.app.inject({ method: 'GET', url: '/health' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ status: 'ok', version: packageVersion });
    } finally {
      await ctx.close();
    }
  });
});
