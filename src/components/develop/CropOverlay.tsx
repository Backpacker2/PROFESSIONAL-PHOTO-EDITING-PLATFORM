"use client";

import { useEffect, useRef } from "react";
import { boxCorners, boxToCrop, cropToBox, limitToImage, MIN_CROP_FRACTION, moveBox, resizeBox, type CropBox, type CropHandle } from "@/modules/develop";
import type { DevelopSettings, RenderParams } from "@/modules/develop";
import { changeCrop, commitCrop, useCropEdit } from "@/state/cropEditStore";
import { useDevelop } from "@/state/developStore";

const HANDLE_NAMES: Record<CropHandle, string> = {
  nw: "top-left corner",
  n: "top edge",
  ne: "top-right corner",
  e: "right edge",
  se: "bottom-right corner",
  s: "bottom edge",
  sw: "bottom-left corner",
  w: "left edge",
};
const HANDLE_CURSORS: Record<CropHandle, string> = {
  n: "ns-resize",
  s: "ns-resize",
  e: "ew-resize",
  w: "ew-resize",
  ne: "nesw-resize",
  sw: "nesw-resize",
  nw: "nwse-resize",
  se: "nwse-resize",
};
/** Handle positions as a blend of the box's corners (nw, ne, se, sw). */
const HANDLE_AT: Record<CropHandle, [number, number]> = {
  nw: [0, 0],
  n: [0.5, 0],
  ne: [1, 0],
  e: [1, 0.5],
  se: [1, 1],
  s: [0.5, 1],
  sw: [0, 1],
  w: [0, 0.5],
};
/** Handle size in screen pixels. */
const HANDLE_SIZE = 12;

/**
 * The crop tool on the photo. The frame under it is rendered uncropped and unrotated (see
 * Viewport), so an output pixel is an image pixel times a fixed scale, and the crop box is drawn
 * rotated by the straighten angle. Sides and corners resize the box (keeping the aspect ratio
 * unless the aspect is Free), dragging inside moves it; each drag is one history step. Enter,
 * Escape or a double-click inside the box finish.
 */
export function CropOverlay({
  params,
  srcSize,
  rect,
}: {
  params: RenderParams;
  srcSize: [number, number];
  rect: { left: number; top: number; width: number; height: number };
}) {
  const crop = useDevelop((s) => s.settings?.crop);
  const setActive = useCropEdit((s) => s.setActive);
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ to: (x: number, y: number) => CropBox; start: DevelopSettings["crop"]; moved: boolean } | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter" && e.key !== "Escape") return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      if (document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      setActive(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setActive]);

  if (!crop) return null;
  const [sw, sh] = srcSize;
  const [W, H] = [params.outWidth, params.outHeight];
  /** Output pixels per image pixel. */
  const sx = W / sw;
  const sy = H / sh;
  const k = W / Math.max(1, rect.width);
  const angle = (crop.angle * Math.PI) / 180;
  const box = cropToBox(crop, sw, sh);
  const corners = boxCorners(box, angle).map(([x, y]) => [x * sx, y * sy] as [number, number]);
  /** A point on the box: u across (0 = left side), v down (0 = top side), in output pixels. */
  const along = (u: number, v: number): [number, number] => {
    const [nw, ne, se, sw2] = corners;
    const top = [nw[0] + (ne[0] - nw[0]) * u, nw[1] + (ne[1] - nw[1]) * u];
    const bottom = [sw2[0] + (se[0] - sw2[0]) * u, sw2[1] + (se[1] - sw2[1]) * u];
    return [top[0] + (bottom[0] - top[0]) * v, top[1] + (bottom[1] - top[1]) * v];
  };
  const polygon = corners.map(([x, y]) => `${x},${y}`).join(" ");

  /** The pointer in image pixels. */
  const pointerImage = (e: React.PointerEvent): [number, number] => {
    const r = svg.current!.getBoundingClientRect();
    return [(((e.clientX - r.left) / r.width) * W) / sx, (((e.clientY - r.top) / r.height) * H) / sy];
  };

  const start = (e: React.PointerEvent, handle: CropHandle | "move") => {
    if (e.button !== 0) return;
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    const [x0, y0] = pointerImage(e);
    const from = cropToBox(crop, sw, sh);
    const ratio = crop.aspect === "free" ? null : from.w / from.h;
    const minSide = MIN_CROP_FRACTION * Math.max(sw, sh);
    drag.current = {
      start: crop,
      moved: false,
      to:
        handle === "move"
          ? (x, y) => moveBox(from, x - x0, y - y0, angle, sw, sh)
          : ratio || handle.length === 1
            ? (x, y) => limitToImage(from, resizeBox(from, handle, x, y, angle, ratio, minSide), angle, sw, sh)
            : (x, y) => {
                // A free corner moves its two sides one after the other, so a side that meets
                // the edge of the photo stops while the other still follows the pointer.
                const across = limitToImage(from, resizeBox(from, handle[1] as CropHandle, x, y, angle, null, minSide), angle, sw, sh);
                return limitToImage(across, resizeBox(across, handle[0] as CropHandle, x, y, angle, null, minSide), angle, sw, sh);
              },
    };
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    e.stopPropagation();
    d.moved = true;
    changeCrop(boxToCrop(d.to(...pointerImage(e)), d.start, sw, sh));
  };
  const onUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    e.stopPropagation();
    if (d.moved) void commitCrop();
  };

  const size = HANDLE_SIZE * k;
  const thirds = [1 / 3, 2 / 3];
  return (
    <svg
      ref={svg}
      className="absolute"
      // Handles on the photo's edge stick out of it: they stay whole and can be grabbed there.
      style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height, pointerEvents: "none", overflow: "visible" }}
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      role="group"
      aria-label="Crop box"
      data-testid="crop-overlay"
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
    >
      {/* Everything outside the crop is dimmed. */}
      <path d={`M0 0H${W}V${H}H0Z M${corners.map(([x, y]) => `${x} ${y}`).join("L")}Z`} fillRule="evenodd" className="fill-black/55" />
      {thirds.map((t) => (
        <g key={t} className="stroke-white/40" strokeWidth={k}>
          <line x1={along(t, 0)[0]} y1={along(t, 0)[1]} x2={along(t, 1)[0]} y2={along(t, 1)[1]} />
          <line x1={along(0, t)[0]} y1={along(0, t)[1]} x2={along(1, t)[0]} y2={along(1, t)[1]} />
        </g>
      ))}
      <polygon
        points={polygon}
        className="fill-transparent stroke-white"
        strokeWidth={1.5 * k}
        style={{ pointerEvents: "all", cursor: "move" }}
        onPointerDown={(e) => start(e, "move")}
        onDoubleClick={(e) => {
          e.stopPropagation();
          setActive(false);
        }}
        data-testid="crop-box"
      />
      {(Object.keys(HANDLE_AT) as CropHandle[]).map((handle) => {
        const [x, y] = along(...HANDLE_AT[handle]);
        return (
          <rect
            key={handle}
            x={x - size / 2}
            y={y - size / 2}
            width={size}
            height={size}
            className="fill-white stroke-black/60"
            strokeWidth={k}
            style={{ pointerEvents: "all", cursor: HANDLE_CURSORS[handle] }}
            onPointerDown={(e) => start(e, handle)}
            role="button"
            aria-label={`Crop ${HANDLE_NAMES[handle]}`}
            data-handle={handle}
          />
        );
      })}
    </svg>
  );
}
