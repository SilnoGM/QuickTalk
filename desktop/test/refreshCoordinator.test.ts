import test from 'node:test';
import assert from 'node:assert/strict';
import { createRefreshCoordinator } from '../src/main/refreshCoordinator.ts';

test('createRefreshCoordinator 合并并发刷新为同一次请求', async () => {
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const coordinator = createRefreshCoordinator(async () => {
    calls += 1;
    await gate;
    return 'ok';
  });

  const first = coordinator.run();
  const second = coordinator.run();
  const third = coordinator.run();
  assert.equal(calls, 1);

  release();
  assert.deepEqual(await Promise.all([first, second, third]), ['ok', 'ok', 'ok']);
  assert.equal(calls, 1);
});

test('createRefreshCoordinator 刷新结束后释放锁，允许下一次刷新', async () => {
  let calls = 0;
  const coordinator = createRefreshCoordinator(async () => {
    calls += 1;
    return 'ok';
  });
  assert.equal(await coordinator.run(), 'ok');
  assert.equal(await coordinator.run(), 'ok');
  assert.equal(calls, 2);
});

test('createRefreshCoordinator 失败或网络结果后都会释放锁', async () => {
  let calls = 0;
  const coordinator = createRefreshCoordinator(async () => {
    calls += 1;
    if (calls === 1) throw new Error('boom');
    if (calls === 2) return 'network';
    return 'ok';
  });

  await assert.rejects(coordinator.run(), /boom/);
  assert.equal(await coordinator.run(), 'network');
  assert.equal(await coordinator.run(), 'ok');
  assert.equal(calls, 3);
});
