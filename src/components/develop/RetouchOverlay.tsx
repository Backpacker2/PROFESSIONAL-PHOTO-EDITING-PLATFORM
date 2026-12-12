"use client";

import { useEffect, useRef } from "react";
import { hasSource, SPOT_LABELS, type RetouchSpot } from "@/modules/develop/retouch";
import { imageToOutput, outputToImage } from "@/modules/develop/pipeline/geometry";
import type { RenderParams } from "@/modules/develop/pipeline/params";
import { useDevelop } from "@/state/developStore";
import { addSpot, changeSpots, commitSpots, removeSpot, spotsNow, updateSpot, useRetouchEdit } from "@/state/retouchEditStore";

/**
 * Spot removal on the photo: a click places a spot (heal/clone get an automatically chosen
 * source), the solid circle is the spot, the dashed circle its source; both can be dragged.
 * Uses output pixel coordinates like MaskOverlay.
 */
export function RetouchOverlay({
  params,
  srcSize,
  rect,
}: {
  params: RenderParams;
  srcSize: [number, number];
  rect: { left: number; top: number; width: number; height: number };
}) {
  const spots = useDevelop((s) => s.settings?.retouch ?? []);
  const selectedId = useRetouchEdit((s) => s.selectedId);
  const select = useRetouchEdit((s) => s.select);
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ move: (u: number, v: number) => RetouchSpot[]; moved: boolean } | null>(null);

  // Delete / Backspace removes the selected spot instead of the photo (not while typing in a field).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Delete" && e.key !== "Backspace") return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      if (target?.closest?.('[role="dialog"]')) return;
      const id = useRetouchEdit.getState().selectedId;
      // The selected spot may be gone (undo): then the key does its normal job.
      if (id && spotsNow().some((s) => s.id === id)) {
        e.preventDefault();
        void removeSpot(id);
      }
    };
    // Capture phase: runs before the global shortcuts, which then skip the handled key
    // (Delete otherwise also moves the photo to the trash).
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const [W, H] = [params.outWidth, params.outHeight];
  const k = W / Math.max(1, rect.width);
  const toOut = (u: number, v: number) => imageToOutput(params, srcSize[0], srcSize[1], u, v);
  const toImage = (ox: number, oy: number) => outputToImage(params, srcSize[0], srcSize[1], ox, oy);
  const pointerOut = (e: React.PointerEvent): [number, number] => {
    const r = svg.current!.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * H];
  };
  /** Spot radius in output pixels. */
  const radiusOut = (s: RetouchSpot) => (s.radius * Math.max(srcSize[0], srcSize[1]) * W) / params.cropSize[0];

  const onBackgroundDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const [u, v] = toImage(...pointerOut(e));
    if (u < 0 || v < 0 || u > 1 || v > 1) return;
    void addSpot(u, v);
  };

  const startDrag = (e: React.PointerEvent, spot: RetouchSpot, part: "spot" | "source") => {
    if (e.button !== 0) return;
    e.stopPropagation();
    select(spot.id);
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    const [u0, v0] = toImage(...pointerOut(e));
    drag.current = {
      moved: false,
      move: (u, v) => {
        const du = u - u0;
        const dv = v - v0;
        const clamp = (n: number) => Math.min(1, Math.max(0, n));
        return updateSpot(
          spot.id,
          part === "spot"
            ? { x: clamp(spot.x + du), y: clamp(spot.y + dv), ...(hasSource(spot.kind) ? {} : { sx: clamp(spot.x + du), sy: clamp(spot.y + dv) }) }
            : { sx: clamp(spot.sx + du), sy: clamp(spot.sy + dv) },
        );
      },
    };
  };
  const onMove = (e: React.PointerEvent) => {
    if (!drag.current) return;
    e.stopPropagation();
    drag.current.moved = true;
    changeSpots(drag.current.move(...toImage(...pointerOut(e))));
  };
  const onUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    e.stopPropagation();
    if (d?.moved) void commitSpots(spotsNow(), "Spot removal: move");
  };

  return (
    <svg
      ref={svg}
      className="absolute"
      style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height, pointerEvents: "all", cursor: "crosshair" }}
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      data-testid="retouch-overlay"
      onPointerDown={onBackgroundDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
    >
      {spots.map((s, i) => {
        const [cx, cy] = toOut(s.x, s.y);
        const r = radiusOut(s);
        const active = s.id === selectedId;
        const stroke = active ? "stroke-accent" : "stroke-white";
        const name = `${SPOT_LABELS[s.kind]} spot ${i + 1}`;
        const source = hasSource(s.kind) ? toOut(s.sx, s.sy) : null;
        return (
          <g key={s.id}>
            {source && (
              <>
                <line x1={source[0]} y1={source[1]} x2={cx} y2={cy} className={stroke} strokeWidth={1 * k} strokeOpacity={0.7} pointerEvents="none" />
                <circle
                  cx={source[0]}
                  cy={source[1]}
                  r={r}
                  className={`fill-transparent ${stroke} cursor-move`}
                  strokeWidth={1.5 * k}
                  strokeDasharray={`${4 * k} ${3 * k}`}
                  onPointerDown={(e) => startDrag(e, s, "source")}
                  role="button"
                  aria-label={`Source of ${name.toLowerCase()}`}
                />
              </>
            )}
            <circle
              cx={cx}
              cy={cy}
              r={r}
              className={`fill-transparent ${stroke} cursor-move`}
              strokeWidth={(active ? 2 : 1.5) * k}
              onPointerDown={(e) => startDrag(e, s, "spot")}
              role="button"
              aria-label={name}
              aria-pressed={active}
            />
          </g>
        );
      })}
    </svg>
  );
}
