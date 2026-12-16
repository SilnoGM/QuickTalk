import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSnoozeRecord,
  parseReminderRecord,
  shouldRemindUpdate
} from '../src/main/updateReminder.ts';

function localDate(year: number, month: number, day: number, hour: number, minute = 0) {
  return new Date(year, month - 1, day, hour, minute, 0, 0);
}

test('首次选稍后更新后，提醒顺延到次日上午 10 点', () => {
  const now = localDate(2026, 12, 16, 15, 30);
  const record = buildSnoozeRecord('2.4.0', now);
  const due = new Date(record.nextPromptAt);

  assert.equal(record.version, '2.4.0');
  assert.equal(due.getFullYear(), 2026);
  assert.equal(due.getMonth(), 11);
  assert.equal(due.getDate(), 17);
  assert.equal(due.getHours(), 10);
  assert.equal(due.getMinutes(), 0);
  assert.equal(due.getSeconds(), 0);
  assert.equal(due.getMilliseconds(), 0);

  assert.equal(shouldRemindUpdate(record, '2.4.0', localDate(2026, 12, 16, 23, 59)), false);
  assert.equal(shouldRemindUpdate(record, '2.4.0', localDate(2026, 12, 17, 9, 59)), false);
  assert.equal(shouldRemindUpdate(record, '2.4.0', localDate(2026, 12, 17, 10, 0)), true);
});

test('第二天再次选稍后更新后，第三天上午 10 点再提醒', () => {
  const secondReminderAt = localDate(2026, 12, 17, 10, 0);
  const record = buildSnoozeRecord('2.4.0', secondReminderAt);
  const due = new Date(record.nextPromptAt);

  assert.equal(due.getFullYear(), 2026);
  assert.equal(due.getMonth(), 11);
  assert.equal(due.getDate(), 18);
  assert.equal(due.getHours(), 10);
  assert.equal(shouldRemindUpdate(record, '2.4.0', localDate(2026, 12, 18, 9, 59)), false);
  assert.equal(shouldRemindUpdate(record, '2.4.0', localDate(2026, 12, 18, 10, 0)), true);
});

test('跨月与跨年时顺延到次日 10 点', () => {
  const monthEnd = buildSnoozeRecord('2.4.0', localDate(2026, 12, 31, 20, 0));
  assert.equal(new Date(monthEnd.nextPromptAt).getFullYear(), 2027);
  assert.equal(new Date(monthEnd.nextPromptAt).getMonth(), 0);
  assert.equal(new Date(monthEnd.nextPromptAt).getDate(), 1);
  assert.equal(new Date(monthEnd.nextPromptAt).getHours(), 10);
});

test('没有记录、版本变化或记录损坏时立即提醒', () => {
  const now = localDate(2026, 12, 16, 12, 0);
  assert.equal(shouldRemindUpdate(null, '2.4.0', now), true);

  const record = buildSnoozeRecord('2.4.0', now);
  assert.equal(shouldRemindUpdate(record, '2.4.1', now), true);
  assert.equal(
    shouldRemindUpdate({ version: '2.4.0', nextPromptAt: 'not-a-date' }, '2.4.0', now),
    true
  );
});

test('解析持久化记录时拒绝非法结构', () => {
  assert.deepEqual(
    parseReminderRecord({ version: '2.4.0', nextPromptAt: '2026-12-17T02:00:00.000Z' }),
    { version: '2.4.0', nextPromptAt: '2026-12-17T02:00:00.000Z' }
  );
  assert.equal(parseReminderRecord(null), null);
  assert.equal(parseReminderRecord({ version: '', nextPromptAt: '2026-12-17T02:00:00.000Z' }), null);
  assert.equal(parseReminderRecord({ version: '2.4.0', nextPromptAt: 'bad' }), null);
  assert.equal(parseReminderRecord('2.4.0'), null);
});
