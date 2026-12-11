"use client";

import { useRef } from "react";

/**
 * The draggable divider of the before/after split view, drawn over the photo. `rect` is the
 * photo's box in viewport coordinates; `position` is the divider's place across it, 0..1.
 * Also works with the keyboard (arrow keys, Home/End) as a slider.
 */
export function SplitDivider({
  rect,
  position,
  onChange,
}: {
  rect: { left: number; top: number; width: number; height: number };
  position: number;
  onChange: (position: number) => void;
}) {
  const dragging = useRef(false);
  const x = rect.left + rect.width * position;

  const moveTo = (clientX: number, target: Element) => {
    // The divider sits inside the viewport, whose box the photo rect is relative to.
    const viewport = target.parentElement!.getBoundingClientRect();
    onChange((clientX - viewport.left - rect.left) / rect.width);
  };

  return (
    <>
      <span className="pointer-events-none absolute rounded bg-black/60 px-2 py-0.5 text-xs" style={{ left: rect.left + 8, top: rect.top + 8 }}>
        Before
      </span>
      <span
        className="pointer-events-none absolute rounded bg-black/60 px-2 py-0.5 text-xs"
        style={{ left: rect.left + rect.width - 8, top: rect.top + 8, transform: "translateX(-100%)" }}
      >
        After
      </span>
      <div
        role="slider"
        tabIndex={0}
        aria-label="Before / after divider"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(position * 100)}
        data-testid="split-divider"
        className="absolute z-10 flex w-5 -translate-x-1/2 cursor-ew-resize justify-center outline-none focus-visible:ring-2 focus-visible:ring-accent"
        style={{ left: x, top: rect.top, height: rect.height }}
        onPointerDown={(e) => {
          // Keep the viewport from panning while the divider is dragged.
          e.stopPropagation();
          e.currentTarget.setPointerCapture(e.pointerId);
          dragging.current = true;
        }}
        onPointerMove={(e) => {
          if (!dragging.current) return;
          e.stopPropagation();
          moveTo(e.clientX, e.currentTarget);
        }}
        onPointerUp={(e) => {
          e.stopPropagation();
          dragging.current = false;
        }}
        onPointerCancel={() => (dragging.current = false)}
        onDoubleClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          const step = e.shiftKey ? 0.1 : 0.02;
          const next =
            e.key === "ArrowLeft" ? position - step : e.key === "ArrowRight" ? position + step : e.key === "Home" ? 0 : e.key === "End" ? 1 : null;
          if (next === null) return;
          e.preventDefault();
          e.stopPropagation();
          onChange(next);
        }}
      >
        <div className="h-full w-0.5 bg-white/90 shadow-[0_0_3px_rgba(0,0,0,0.8)]" />
      </div>
    </>
  );
}
