// 更新提醒的「稍后更新」排期：按本地时区每天上午 10:00 提醒一次。
export const REMINDER_HOUR = 10;

export type UpdateReminderRecord = {
  version: string;
  nextPromptAt: string;
};

export function buildSnoozeRecord(version: string, now: Date): UpdateReminderRecord {
  const next = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
    REMINDER_HOUR,
    0,
    0,
    0
  );
  return { version, nextPromptAt: next.toISOString() };
}

export function shouldRemindUpdate(
  record: UpdateReminderRecord | null,
  version: string,
  now: Date
): boolean {
  if (!record || record.version !== version) return true;
  const due = Date.parse(record.nextPromptAt);
  if (!Number.isFinite(due)) return true;
  return now.getTime() >= due;
}

export function parseReminderRecord(value: unknown): UpdateReminderRecord | null {
  if (!value || typeof value !== 'object') return null;
  const source = value as Partial<UpdateReminderRecord>;
  if (typeof source.version !== 'string' || !source.version.trim()) return null;
  if (typeof source.nextPromptAt !== 'string') return null;
  if (!Number.isFinite(Date.parse(source.nextPromptAt))) return null;
  return { version: source.version, nextPromptAt: source.nextPromptAt };
}
