"use client";

/** Vertical drag handle that reports the new panel width. */
export function ResizeHandle({ side, width, onResize }: { side: "left" | "right"; width: number; onResize(width: number): void }) {
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${side} panel`}
      className="w-1 shrink-0 cursor-col-resize bg-transparent hover:bg-accent/40"
      onPointerDown={(e) => {
        const startX = e.clientX;
        const startWidth = width;
        const target = e.currentTarget;
        target.setPointerCapture(e.pointerId);
        const move = (ev: PointerEvent) => onResize(startWidth + (side === "left" ? ev.clientX - startX : startX - ev.clientX));
        const up = () => {
          target.removeEventListener("pointermove", move);
          target.removeEventListener("pointerup", up);
        };
        target.addEventListener("pointermove", move);
        target.addEventListener("pointerup", up);
      }}
    />
  );
}
