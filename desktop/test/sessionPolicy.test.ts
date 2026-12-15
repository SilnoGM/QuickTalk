import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyRefreshFailure, resolveUnauthorizedAction } from '../src/main/sessionPolicy.ts';

test('classifyRefreshFailure 仅把 401 视为登录失效', () => {
  assert.equal(classifyRefreshFailure(401), 'auth');
  assert.equal(classifyRefreshFailure(0), 'network');
  assert.equal(classifyRefreshFailure(500), 'network');
  assert.equal(classifyRefreshFailure(undefined), 'network');
});

test('resolveUnauthorizedAction 根据访问令牌是否已被刷新决定动作', () => {
  assert.equal(resolveUnauthorizedAction('token-a', 'token-a'), 'refresh');
  assert.equal(resolveUnauthorizedAction('token-b', 'token-a'), 'retry');
  assert.equal(resolveUnauthorizedAction(null, 'token-a'), 'auth');
});
