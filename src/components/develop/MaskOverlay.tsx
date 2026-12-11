"use client";

import { useRef, useState } from "react";
import { conversionMatrix, decode, encode } from "@/modules/develop/color";
import { brushCost, MAX_BRUSH_COST, strokeCost, type BrushStroke, type LinearComponent, type Mask, type MaskComponent, type RadialComponent } from "@/modules/develop/masks";
import { imageToOutput, outputToImage } from "@/modules/develop/pipeline/geometry";
import type { RenderParams } from "@/modules/develop/pipeline/params";
import { useDevelop } from "@/state/developStore";
import { changeMasks, commitMasks, updateComponent, useMaskEdit } from "@/state/maskEditStore";

/**
 * Editing the selected mask part on the photo: handles for linear and radial gradients,
 * painting for the brush and the colour picker for colour ranges.
 *
 * The SVG covers the rendered image exactly and uses output pixel coordinates (viewBox), so
 * mask geometry (image space) is drawn with imageToOutput and pointer positions are read back
 * with outputToImage.
 */
export function MaskOverlay({
  params,
  srcSize,
  rect,
  samplePixel,
}: {
  params: RenderParams;
  srcSize: [number, number];
  /** Position and size of the rendered image inside the viewport, in CSS pixels. */
  rect: { left: number; top: number; width: number; height: number };
  /** Colour shown at an output pixel (8-bit sRGB), for the colour picker. */
  samplePixel(ox: number, oy: number): [number, number, number] | null;
}) {
  const maskId = useMaskEdit((s) => s.maskId);
  const componentId = useMaskEdit((s) => s.componentId);
  const brush = useMaskEdit((s) => s.brush);
  const picking = useMaskEdit((s) => s.picking);
  const setPicking = useMaskEdit((s) => s.setPicking);
  const mask = useDevelop((s) => s.settings?.masks.find((m) => m.id === maskId) ?? null);
  const component = mask?.components.find((c) => c.id === componentId) ?? null;
  const svg = useRef<SVGSVGElement>(null);
  const [cursor, setCursor] = useState<[number, number] | null>(null);
  const drag = useRef<((u: number, v: number) => Mask[]) | null>(null);
  /** The stroke being painted, and the brush work of the photo's other strokes. */
  const painting = useRef<{ stroke: BrushStroke; lastOut: [number, number]; otherCost: number } | null>(null);
  /** The brush component's strokes before the one being painted. */
  const strokeBase = useRef<BrushStroke[]>([]);

  if (!mask || !component) return null;
  const [W, H] = [params.outWidth, params.outHeight];
  /** Output pixels per CSS pixel: keeps handles the same size on screen at every zoom. */
  const k = W / Math.max(1, rect.width);
  const toOut = (u: number, v: number) => imageToOutput(params, srcSize[0], srcSize[1], u, v);
  const toImage = (ox: number, oy: number) => outputToImage(params, srcSize[0], srcSize[1], ox, oy);
  const pointerOut = (e: React.PointerEvent): [number, number] => {
    const r = svg.current!.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * H];
  };
  const [ax, ay] = params.maskAspect;
  /** Brush radius in output pixels. */
  const brushRadiusOut = (brush.size * Math.max(srcSize[0], srcSize[1]) * W) / params.cropSize[0];

  const startDrag = (e: React.PointerEvent, move: (u: number, v: number) => Mask[]) => {
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    drag.current = move;
  };
  const onMove = (e: React.PointerEvent) => {
    const out = pointerOut(e);
    if (component.type === "brush") setCursor(out);
    if (drag.current) {
      e.stopPropagation();
      changeMasks(drag.current(...toImage(...out)));
    }
    const p = painting.current;
    // Points closer than a fifth of the radius add nothing visible but cost rasterisation time.
    if (p && Math.hypot(out[0] - p.lastOut[0], out[1] - p.lastOut[1]) >= Math.max(2 * k, 0.2 * brushRadiusOut)) {
      e.stopPropagation();
      const next = { ...p.stroke, points: [...p.stroke.points, ...toImage(...out)] };
      if (p.otherCost + strokeCost(next) > MAX_BRUSH_COST) {
        useMaskEdit.getState().setBrushLimit(true);
        return;
      }
      p.lastOut = out;
      p.stroke = next;
      changeMasks(withStroke(p.stroke));
    }
  };
  const onUp = (e: React.PointerEvent) => {
    if (drag.current) {
      drag.current = null;
      void commitMasks(useDevelop.getState().settings?.masks ?? [], `Mask: move ${component.type === "linear" ? "linear gradient" : "radial gradient"}`);
    }
    if (painting.current) {
      painting.current = null;
      void commitMasks(useDevelop.getState().settings?.masks ?? [], "Mask: brush stroke");
    }
    e.stopPropagation();
  };

  /** The mask list with `stroke` as the brush component's newest stroke. */
  const withStroke = (stroke: BrushStroke) =>
    updateComponent(mask.id, component.id, (c) => (c.type === "brush" ? { ...c, strokes: [...strokeBase.current, stroke] } : c));

  const paintDown = (e: React.PointerEvent) => {
    if (component.type !== "brush" || e.button !== 0) return;
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    const out = pointerOut(e);
    strokeBase.current = component.strokes;
    const stroke: BrushStroke = { size: brush.size, feather: brush.feather, flow: brush.flow, density: brush.density, erase: brush.erase || e.altKey, points: toImage(...out) };
    const otherCost = brushCost(useDevelop.getState().settings?.masks ?? []);
    const limited = otherCost + strokeCost(stroke) > MAX_BRUSH_COST;
    useMaskEdit.getState().setBrushLimit(limited);
    if (limited) return;
    painting.current = { stroke, lastOut: out, otherCost };
    changeMasks(withStroke(stroke));
  };

  const pickDown = (e: React.PointerEvent) => {
    if (component.type !== "color") return;
    e.stopPropagation();
    const [ox, oy] = pointerOut(e);
    const rgb = samplePixel(Math.floor(ox), Math.floor(oy));
    setPicking(false);
    if (!rgb) return;
    // Displayed sRGB → encoded working space (the space the mask compares colours in).
    const m = conversionMatrix("srgb", "rec2020");
    const lin = rgb.map((v) => decode(v / 255));
    const work = [0, 1, 2].map((r) => Math.min(1, Math.max(0, encode(m[r * 3] * lin[0] + m[r * 3 + 1] * lin[1] + m[r * 3 + 2] * lin[2])))) as [number, number, number];
    void commitMasks(updateComponent(mask.id, component.id, (c) => ({ ...c, sample: work }) as MaskComponent), "Mask: pick colour");
  };

  const capturing = component.type === "brush" || (component.type === "color" && picking);
  const handle = (x: number, y: number, label: string, onDown: (e: React.PointerEvent) => void) => (
    <circle
      cx={x}
      cy={y}
      r={6 * k}
      className="cursor-move fill-white stroke-black"
      strokeWidth={1.5 * k}
      style={{ pointerEvents: "all" }}
      onPointerDown={onDown}
      aria-label={label}
      role="button"
    />
  );

  return (
    <svg
      ref={svg}
      className="absolute"
      style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height, pointerEvents: capturing ? "all" : "none", cursor: capturing ? "crosshair" : undefined }}
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      data-testid="mask-overlay"
      onPointerDown={component.type === "brush" ? paintDown : component.type === "color" && picking ? pickDown : undefined}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onPointerLeave={() => setCursor(null)}
    >
      {component.type === "linear" && <LinearHandles c={component} toOut={toOut} k={k} handle={handle} startDrag={startDrag} maskId={mask.id} />}
      {component.type === "radial" && (
        <RadialHandles c={component} toOut={toOut} k={k} handle={handle} startDrag={startDrag} maskId={mask.id} aspect={[ax, ay]} />
      )}
      {component.type === "brush" && cursor && (
        <circle
          cx={cursor[0]}
          cy={cursor[1]}
          r={brushRadiusOut}
          className="fill-none stroke-white"
          strokeWidth={1.5 * k}
          strokeDasharray={brush.erase ? `${4 * k} ${3 * k}` : undefined}
          pointerEvents="none"
        />
      )}
    </svg>
  );
}

type Handle = (x: number, y: number, label: string, onDown: (e: React.PointerEvent) => void) => React.ReactNode;
type StartDrag = (e: React.PointerEvent, move: (u: number, v: number) => Mask[]) => void;

function LinearHandles({
  c,
  toOut,
  k,
  handle,
  startDrag,
  maskId,
}: {
  c: LinearComponent;
  toOut(u: number, v: number): [number, number];
  k: number;
  handle: Handle;
  startDrag: StartDrag;
  maskId: string;
}) {
  const a = toOut(c.x0, c.y0);
  const b = toOut(c.x1, c.y1);
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy) || 1;
  // Long lines perpendicular to the gradient direction through the start and end points.
  const px = (-dy / len) * 1e5;
  const py = (dx / len) * 1e5;
  const line = (p: [number, number], dashed: boolean) => (
    <line x1={p[0] - px} y1={p[1] - py} x2={p[0] + px} y2={p[1] + py} className="stroke-white" strokeWidth={1.5 * k} strokeDasharray={dashed ? `${6 * k} ${4 * k}` : undefined} />
  );
  const set = (patch: Partial<LinearComponent>) => updateComponent(maskId, c.id, (x) => ({ ...x, ...patch }) as MaskComponent);
  return (
    <g>
      {line(a, false)}
      {line(b, true)}
      {handle(a[0], a[1], "Gradient start", (e) => startDrag(e, (u, v) => set({ x0: u, y0: v })))}
      {handle(b[0], b[1], "Gradient end", (e) => startDrag(e, (u, v) => set({ x1: u, y1: v })))}
      {handle((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, "Move gradient", (e) => {
        const mid = [(c.x0 + c.x1) / 2, (c.y0 + c.y1) / 2];
        startDrag(e, (u, v) => set({ x0: c.x0 + u - mid[0], y0: c.y0 + v - mid[1], x1: c.x1 + u - mid[0], y1: c.y1 + v - mid[1] }));
      })}
    </g>
  );
}

function RadialHandles({
  c,
  toOut,
  k,
  handle,
  startDrag,
  maskId,
  aspect,
}: {
  c: RadialComponent;
  toOut(u: number, v: number): [number, number];
  k: number;
  handle: Handle;
  startDrag: StartDrag;
  maskId: string;
  aspect: [number, number];
}) {
  const [ax, ay] = aspect;
  const angle = (c.angle * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  /** Point on the ellipse (scale 1 = edge) at parameter t, in image space. */
  const at = (t: number, scale = 1): [number, number] => {
    const ex = c.rx * scale * Math.cos(t);
    const ey = c.ry * scale * Math.sin(t);
    return [(c.cx * ax + cos * ex - sin * ey) / ax, (c.cy * ay + sin * ex + cos * ey) / ay];
  };
  const outline = (scale: number) =>
    Array.from({ length: 64 }, (_, i) => toOut(...at((i / 64) * Math.PI * 2, scale)))
      .map((p) => p.join(","))
      .join(" ");
  const center = toOut(c.cx, c.cy);
  const xHandle = toOut(...at(0));
  const yHandle = toOut(...at(Math.PI / 2));
  const set = (patch: Partial<RadialComponent>) => updateComponent(maskId, c.id, (x) => ({ ...x, ...patch }) as MaskComponent);
  /** Pointer position relative to the centre, in aspect space. */
  const rel = (u: number, v: number) => [u * ax - c.cx * ax, v * ay - c.cy * ay] as const;
  return (
    <g>
      <polygon points={outline(1)} className="fill-none stroke-white" strokeWidth={1.5 * k} />
      {c.feather > 0 && <polygon points={outline(1 - c.feather / 100)} className="fill-none stroke-white/70" strokeWidth={k} strokeDasharray={`${5 * k} ${4 * k}`} />}
      {handle(center[0], center[1], "Move radial gradient", (e) => startDrag(e, (u, v) => set({ cx: u, cy: v })))}
      {handle(xHandle[0], xHandle[1], "Radial width and angle", (e) =>
        startDrag(e, (u, v) => {
          const [dx, dy] = rel(u, v);
          return set({ rx: Math.max(0.005, Math.hypot(dx, dy)), angle: (Math.atan2(dy, dx) * 180) / Math.PI });
        }),
      )}
      {handle(yHandle[0], yHandle[1], "Radial height", (e) =>
        startDrag(e, (u, v) => {
          const [dx, dy] = rel(u, v);
          return set({ ry: Math.max(0.005, Math.abs(-sin * dx + cos * dy)) });
        }),
      )}
    </g>
  );
}
