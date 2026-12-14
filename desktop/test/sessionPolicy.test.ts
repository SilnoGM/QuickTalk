import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyRefreshFailure } from '../src/main/sessionPolicy.ts';

test('classifyRefreshFailure 仅把 401 视为登录失效', () => {
  assert.equal(classifyRefreshFailure(401), 'auth');
  assert.equal(classifyRefreshFailure(0), 'network');
  assert.equal(classifyRefreshFailure(500), 'network');
  assert.equal(classifyRefreshFailure(undefined), 'network');
});
