import test from 'node:test';
import assert from 'node:assert/strict';
import { createWindowDragTracker } from '../src/main/windowDrag.ts';

test('createWindowDragTracker 拖动过程中固定窗口宽高', () => {
  const tracker = createWindowDragTracker(
    { x: 100, y: 100 },
    { x: 20, y: 30, width: 480, height: 720 }
  );

  assert.deepEqual(tracker.nextBounds({ x: 150, y: 130 }), {
    x: 70,
    y: 60,
    width: 480,
    height: 720
  });
  assert.deepEqual(tracker.nextBounds({ x: 400, y: 500 }), {
    x: 320,
    y: 430,
    width: 480,
    height: 720
  });
});

test('createWindowDragTracker 忽略位置未变化的重复调用', () => {
  const tracker = createWindowDragTracker(
    { x: 100, y: 100 },
    { x: 20, y: 30, width: 480, height: 720 }
  );

  assert.equal(tracker.nextBounds({ x: 100, y: 100 }), null);
  assert.deepEqual(tracker.nextBounds({ x: 101, y: 100 }), {
    x: 21,
    y: 30,
    width: 480,
    height: 720
  });
  assert.equal(tracker.nextBounds({ x: 101, y: 100 }), null);
  assert.deepEqual(tracker.nextBounds({ x: 100, y: 100 }), {
    x: 20,
    y: 30,
    width: 480,
    height: 720
  });
});

test('createWindowDragTracker 支持负坐标显示器并保持指针偏移', () => {
  const tracker = createWindowDragTracker(
    { x: -100, y: 50 },
    { x: -80, y: 40, width: 480.4, height: 720.2 }
  );

  assert.deepEqual(tracker.nextBounds({ x: -110, y: 70 }), {
    x: -90,
    y: 60,
    width: 480,
    height: 720
  });
});
