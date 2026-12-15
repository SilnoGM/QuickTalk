import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createRefreshCoordinator,
  resolveUnauthorizedAction
} from '../src/sessionPolicy.ts';

test('createRefreshCoordinator 合并并发刷新为同一次请求', async () => {
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const coordinator = createRefreshCoordinator(async () => {
    calls += 1;
    await gate;
    return true;
  });

  const first = coordinator.run();
  const second = coordinator.run();
  assert.equal(calls, 1);
  release();
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.equal(calls, 1);
});

test('createRefreshCoordinator 在刷新结束后释放锁', async () => {
  let calls = 0;
  const coordinator = createRefreshCoordinator(async () => {
    calls += 1;
    return calls === 1;
  });
  assert.equal(await coordinator.run(), true);
  assert.equal(await coordinator.run(), false);
  assert.equal(calls, 2);
});

test('resolveUnauthorizedAction 根据访问令牌是否已被刷新决定动作', () => {
  assert.equal(resolveUnauthorizedAction('token-a', 'token-a'), 'refresh');
  assert.equal(resolveUnauthorizedAction('token-b', 'token-a'), 'retry');
  assert.equal(resolveUnauthorizedAction(null, 'token-a'), 'auth');
});
