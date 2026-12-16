export type WindowPoint = { x: number; y: number };
export type WindowRect = { x: number; y: number; width: number; height: number };

export type WindowDragTracker = {
  nextBounds(point: WindowPoint): WindowRect | null;
};

// Windows 无边框窗口带 thickFrame 时，Electron 的 setPosition 会重新读取
// 当前窗口尺寸，并在 DIP 与物理像素换算时累积舍入误差，导致拖动越拖越大。
// 拖动开始时固定一次宽高，后续只更新位置；位置未变化时不重复写入。
export function createWindowDragTracker(
  startCursor: WindowPoint,
  startBounds: WindowRect
): WindowDragTracker {
  const width = Math.max(1, Math.round(startBounds.width));
  const height = Math.max(1, Math.round(startBounds.height));
  const offsetX = startCursor.x - startBounds.x;
  const offsetY = startCursor.y - startBounds.y;
  let lastX: number | null = Math.round(startBounds.x);
  let lastY: number | null = Math.round(startBounds.y);

  return {
    nextBounds(point) {
      const x = Math.round(point.x - offsetX);
      const y = Math.round(point.y - offsetY);
      if (x === lastX && y === lastY) return null;
      lastX = x;
      lastY = y;
      return { x, y, width, height };
    }
  };
}
