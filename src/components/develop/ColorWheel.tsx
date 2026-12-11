"use client";

import { useRef } from "react";

/**
 * Hue/saturation wheel for colour grading: angle = hue (0..360), distance = saturation (0..100).
 * Reports live changes while dragging (or with the arrow keys) and one commit when released.
 */
export function ColorWheel({
  hue,
  saturation,
  size = 112,
  label,
  onChange,
  onCommit,
}: {
  hue: number;
  saturation: number;
  size?: number;
  label: string;
  onChange(hue: number, saturation: number): void;
  onCommit(): void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);

  const update = (clientX: number, clientY: number) => {
    const rect = ref.current!.getBoundingClientRect();
    const dx = clientX - (rect.left + rect.width / 2);
    const dy = clientY - (rect.top + rect.height / 2);
    const radius = rect.width / 2;
    const h = ((Math.atan2(-dy, dx) * 180) / Math.PI + 360) % 360;
    const s = Math.min(100, (Math.hypot(dx, dy) / radius) * 100);
    onChange(Math.round(h), Math.round(s));
  };

  const angle = (hue * Math.PI) / 180;
  const r = (saturation / 100) * (size / 2);
  const knobX = size / 2 + Math.cos(angle) * r;
  const knobY = size / 2 - Math.sin(angle) * r;

  return (
    <div
      ref={ref}
      role="slider"
      aria-label={label}
      aria-valuetext={`Hue ${hue}°, saturation ${saturation}`}
      aria-valuenow={saturation}
      aria-valuemin={0}
      aria-valuemax={100}
      title="Arrow keys: left/right hue, up/down saturation (Shift for larger steps)"
      tabIndex={0}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 10 : 1;
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") onChange((hue + (e.key === "ArrowLeft" ? step : -step) + 360) % 360, saturation);
        else if (e.key === "ArrowUp" || e.key === "ArrowDown") onChange(hue, Math.min(100, Math.max(0, saturation + (e.key === "ArrowUp" ? step : -step))));
        else return;
        e.preventDefault();
      }}
      onKeyUp={(e) => {
        if (e.key.startsWith("Arrow")) onCommit();
      }}
      className="relative mx-auto touch-none rounded-full"
      style={{
        width: size,
        height: size,
        // Hue sweep (counter-clockwise from 3 o'clock = red, matching the angle maths above)
        // with a radial fade to neutral grey in the centre.
        background:
          "radial-gradient(circle, #8a8a8a 0%, rgba(138,138,138,0) 70%), conic-gradient(from 90deg, #ff0000, #ff00ff, #0000ff, #00ffff, #00ff00, #ffff00, #ff0000)",
      }}
      onPointerDown={(e) => {
        dragging.current = true;
        (e.target as Element).setPointerCapture?.(e.pointerId);
        update(e.clientX, e.clientY);
      }}
      onPointerMove={(e) => dragging.current && update(e.clientX, e.clientY)}
      onPointerUp={() => {
        if (!dragging.current) return;
        dragging.current = false;
        onCommit();
      }}
      onDoubleClick={() => {
        onChange(hue, 0);
        onCommit();
      }}
    >
      <span
        className="pointer-events-none absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow"
        style={{ left: knobX, top: knobY }}
      />
    </div>
  );
}
