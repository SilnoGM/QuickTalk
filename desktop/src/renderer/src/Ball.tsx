import { useRef, useState } from 'react';
import Mark from './BrandMark';

export default function Ball() {
  const [dragging, setDragging] = useState(false);
  const movedRef = useRef(false);
  const startRef = useRef({ x: 0, y: 0 });

  async function pointerDown(event: React.PointerEvent<HTMLDivElement>) {
    event.currentTarget.setPointerCapture(event.pointerId);
    movedRef.current = false;
    startRef.current = { x: event.screenX, y: event.screenY };
    setDragging(true);
    await window.quicktalk.ballDragStart({ offsetX: event.clientX, offsetY: event.clientY });
  }

  function pointerMove(event: React.PointerEvent<HTMLDivElement>) {
    if (!dragging) return;
    const dx = event.screenX - startRef.current.x;
    const dy = event.screenY - startRef.current.y;
    if (Math.abs(dx) + Math.abs(dy) < 4) return;
    movedRef.current = true;
    void window.quicktalk.ballDragMove({ screenX: event.screenX, screenY: event.screenY });
  }

  async function pointerUp(event: React.PointerEvent<HTMLDivElement>) {
    event.currentTarget.releasePointerCapture(event.pointerId);
    setDragging(false);
    if (movedRef.current) {
      await window.quicktalk.ballDragEnd();
    } else {
      await window.quicktalk.togglePanel();
    }
  }

  return (
    <div
      className="ball-root"
      onPointerDown={pointerDown}
      onPointerMove={pointerMove}
      onPointerUp={pointerUp}
      onContextMenu={(event) => event.preventDefault()}
      title="QuickTalk-千树聊单助手"
    >
      <Mark />
    </div>
  );
}
