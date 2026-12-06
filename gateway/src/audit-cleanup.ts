import { eq, lt } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { appSettings, auditLogs } from './db/schema.js';
import type { AppDb } from './db/types.js';

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const CLEANUP_HOUR = 3;
const CLEANUP_MINUTE = 30;
const LAST_CLEANUP_KEY = 'audit.last_cleanup';
const RETENTION_KEY = 'audit_retention_days';

export function readRetentionDays(db: AppDb): number {
  const row = db.select().from(appSettings).where(eq(appSettings.key, RETENTION_KEY)).get();
  const value = Number(row?.value ?? 180);
  return Number.isFinite(value) && value >= 0 ? value : 180;
}

function writeSetting(db: AppDb, key: string, value: string) {
  const now = new Date().toISOString();
  db.insert(appSettings)
    .values({ key, value, updatedAt: now })
    .onConflictDoUpdate({ target: appSettings.key, set: { value, updatedAt: now } })
    .run();
}

function lastScheduledAt(now: Date) {
  const local = new Date(now.getTime() + SHANGHAI_OFFSET_MS);
  const scheduledLocal = Date.UTC(
    local.getUTCFullYear(),
    local.getUTCMonth(),
    local.getUTCDate(),
    CLEANUP_HOUR,
    CLEANUP_MINUTE
  );
  const scheduled = scheduledLocal - SHANGHAI_OFFSET_MS;
  return scheduled > now.getTime() ? scheduled - 24 * 60 * 60 * 1000 : scheduled;
}

function nextScheduledAt(now: Date) {
  const local = new Date(now.getTime() + SHANGHAI_OFFSET_MS);
  let scheduledLocal = Date.UTC(
    local.getUTCFullYear(),
    local.getUTCMonth(),
    local.getUTCDate(),
    CLEANUP_HOUR,
    CLEANUP_MINUTE
  );
  if (scheduledLocal <= local.getTime()) scheduledLocal += 24 * 60 * 60 * 1000;
  return scheduledLocal - SHANGHAI_OFFSET_MS;
}

export function runAuditCleanup(db: AppDb, now = new Date()) {
  const retentionDays = readRetentionDays(db);
  if (retentionDays === 0) {
    return { deleted: 0, retentionDays, skipped: true as const };
  }
  const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
  const result = db.delete(auditLogs).where(lt(auditLogs.createdAt, cutoff)).run();
  writeSetting(db, LAST_CLEANUP_KEY, now.toISOString());
  return { deleted: result.changes, retentionDays, cutoff, skipped: false as const };
}

export function startAuditCleanup(db: AppDb, log: FastifyBaseLogger) {
  const run = (reason: 'startup' | 'scheduled') => {
    try {
      const result = runAuditCleanup(db);
      if (result.skipped) {
        log.info({ reason, retentionDays: result.retentionDays }, 'audit cleanup skipped (permanent retention)');
      } else {
        log.info(
          { reason, deleted: result.deleted, retentionDays: result.retentionDays, cutoff: result.cutoff },
          'audit cleanup completed'
        );
      }
    } catch (error) {
      log.error({ err: error, reason }, 'audit cleanup failed');
    }
  };

  try {
    const last = db.select().from(appSettings).where(eq(appSettings.key, LAST_CLEANUP_KEY)).get();
    const lastTime = last?.value ? new Date(last.value).getTime() : 0;
    if (!last?.value || lastTime < lastScheduledAt(new Date())) {
      run('startup');
    }
  } catch (error) {
    log.error({ err: error }, 'audit cleanup startup check failed');
  }

  let timer: NodeJS.Timeout | null = null;
  const schedule = () => {
    const delay = Math.max(1000, nextScheduledAt(new Date()) - Date.now());
    timer = setTimeout(() => {
      run('scheduled');
      schedule();
    }, delay);
    timer.unref?.();
  };
  schedule();

  return () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
}
