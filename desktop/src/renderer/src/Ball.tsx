import { useRef, useState } from 'react';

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
      <svg viewBox="0 0 64 64" width="64" height="64" aria-label="QuickTalk">
        <defs>
          <linearGradient id="qtBall" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#3B82F6" />
            <stop offset="1" stopColor="#2563EB" />
          </linearGradient>
        </defs>
        <circle cx="32" cy="32" r="32" fill="url(#qtBall)" />
        <path
          d="M14.5 17.5h19a6 6 0 0 1 6 6v6a6 6 0 0 1-6 6H25l-5.5 4.6V35.5h-5a6 6 0 0 1-6-6v-6a6 6 0 0 1 6-6z"
          fill="#FFFFFF"
          opacity=".4"
        />
        <path
          d="M30.5 26h15.5a5.5 5.5 0 0 1 5.5 5.5v5a5.5 5.5 0 0 1-5.5 5.5H39l-4.5 3.8V42h-4a5.5 5.5 0 0 1-5.5-5.5v-5A5.5 5.5 0 0 1 30.5 26z"
          fill="#FFFFFF"
        />
        <g fill="#2563EB">
          <circle cx="36.4" cy="34" r="1.4" />
          <circle cx="41.4" cy="34" r="1.4" />
          <circle cx="46.4" cy="34" r="1.4" />
        </g>
      </svg>
    </div>
  );
}
