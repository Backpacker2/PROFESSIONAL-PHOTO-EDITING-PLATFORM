"use client";

import { useEffect } from "react";

/**
 * Takes the next click on the photo for a colour pick (Point Color) and reports it as an output
 * pixel position; Escape cancels.
 */
export function PickOverlay({
  outSize,
  rect,
  onPick,
  onCancel,
}: {
  outSize: [number, number];
  rect: { left: number; top: number; width: number; height: number };
  onPick(ox: number, oy: number): void;
  onCancel(): void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector('[role="dialog"]')) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      // An open menu closes first; the next Escape cancels the pick.
      if (target?.closest('[role="menu"]')) return;
      // Escape cancels only the pick: captured first, it does not reach the crop tool's listener.
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onCancel]);

  return (
    <div
      className="absolute cursor-crosshair"
      style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
      data-testid="pick-overlay"
      aria-label="Click a colour on the photo"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        const r = e.currentTarget.getBoundingClientRect();
        const ox = Math.floor(((e.clientX - r.left) / r.width) * outSize[0]);
        const oy = Math.floor(((e.clientY - r.top) / r.height) * outSize[1]);
        onPick(Math.min(outSize[0] - 1, Math.max(0, ox)), Math.min(outSize[1] - 1, Math.max(0, oy)));
      }}
    />
  );
}
