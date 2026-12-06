import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { runAuditCleanup } from '../src/audit-cleanup.js';
import { appSettings, auditLogs } from '../src/db/schema.js';
import { createTestContext, type TestContext } from './helpers.js';

describe('audit cleanup', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await createTestContext();
  });

  afterEach(async () => {
    await ctx.close();
  });

  function insertLog(createdAt: string) {
    ctx.client.db
      .insert(auditLogs)
      .values({
        id: randomUUID(),
        action: 'test',
        targetType: 'test',
        metadataJson: '{}',
        createdAt
      })
      .run();
  }

  it('deletes only expired logs and records the run', () => {
    const now = new Date('2026-12-04T12:00:00.000Z');
    insertLog(new Date(now.getTime() - 181 * 24 * 60 * 60 * 1000).toISOString());
    insertLog(new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000).toISOString());
    ctx.client.db
      .insert(appSettings)
      .values({ key: 'audit_retention_days', value: '180', updatedAt: now.toISOString() })
      .run();

    const result = runAuditCleanup(ctx.client.db, now);
    expect(result).toMatchObject({ deleted: 1, retentionDays: 180, skipped: false });
    expect(ctx.client.db.select().from(auditLogs).all()).toHaveLength(1);
    const last = ctx.client.db
      .select()
      .from(appSettings)
      .where(eq(appSettings.key, 'audit.last_cleanup'))
      .get();
    expect(last?.value).toBe(now.toISOString());
  });

  it('keeps logs forever when retention is zero', () => {
    insertLog(new Date(Date.now() - 400 * 24 * 60 * 60 * 1000).toISOString());
    ctx.client.db
      .insert(appSettings)
      .values({ key: 'audit_retention_days', value: '0', updatedAt: new Date().toISOString() })
      .run();
    const result = runAuditCleanup(ctx.client.db);
    expect(result).toMatchObject({ skipped: true, deleted: 0 });
    expect(ctx.client.db.select().from(auditLogs).all()).toHaveLength(1);
  });
});
