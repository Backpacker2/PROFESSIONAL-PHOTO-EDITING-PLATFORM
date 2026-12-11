"use client";

import { useRef, useState } from "react";
import { MonotoneCurve } from "@/modules/develop/curve";
import type { CurvePoint } from "@/modules/develop/settings";
import { useDevelop } from "@/state/developStore";
import { Segmented } from "../ui/Segmented";

type Channel = "master" | "red" | "green" | "blue";
const CHANNELS: ReadonlyArray<{ value: Channel; label: string }> = [
  { value: "master", label: "RGB" },
  { value: "red", label: "Red" },
  { value: "green", label: "Green" },
  { value: "blue", label: "Blue" },
];
const STROKE: Record<Channel, string> = { master: "#dcdcde", red: "#e05050", green: "#50c060", blue: "#5080e8" };
const SIZE = 256;
const MAX_POINTS = 16;

/**
 * Point curve editor. Click to add a point, drag to move, double-click a point to remove it.
 * The first and last point can move vertically only (they define black and white output).
 */
/** Stable empty value (a zustand selector must not return a new array each call). */
const NO_POINTS: ReadonlyArray<{ x: number; y: number }> = [];

export function ToneCurveEditor() {
  const [channel, setChannel] = useState<Channel>("master");
  const points = useDevelop((s) => s.settings?.toneCurve[channel] ?? NO_POINTS);
  const change = useDevelop((s) => s.change);
  const commit = useDevelop((s) => s.commit);
  const svg = useRef<SVGSVGElement>(null);
  const [dragIndex, setDragIndex] = useState<number | null>(null);

  const toCurve = (clientX: number, clientY: number): CurvePoint => {
    const rect = svg.current!.getBoundingClientRect();
    const x = ((clientX - rect.left) / rect.width) * 255;
    const y = (1 - (clientY - rect.top) / rect.height) * 255;
    return { x: Math.round(Math.min(255, Math.max(0, x))), y: Math.round(Math.min(255, Math.max(0, y))) };
  };

  const setPoints = (next: CurvePoint[]) => change(`toneCurve.${channel}`, next);

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const p = toCurve(e.clientX, e.clientY);
    // Grab an existing point within 8 curve units, otherwise insert a new one.
    let index = points.findIndex((q) => Math.hypot(q.x - p.x, q.y - p.y) < 8);
    if (index < 0) {
      if (points.length >= MAX_POINTS) return;
      const next = [...points, p].sort((a, b) => a.x - b.x);
      index = next.indexOf(p);
      setPoints(next);
    }
    setDragIndex(index);
    (e.target as Element).setPointerCapture?.(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (dragIndex === null) return;
    const p = toCurve(e.clientX, e.clientY);
    const next = points.map((q) => ({ ...q }));
    const last = next.length - 1;
    if (dragIndex === 0 || dragIndex === last) {
      next[dragIndex].y = p.y;
    } else {
      // Keep points ordered: a point cannot pass its neighbours.
      next[dragIndex] = { x: Math.min(next[dragIndex + 1].x - 1, Math.max(next[dragIndex - 1].x + 1, p.x)), y: p.y };
    }
    setPoints(next);
  };

  const onPointerUp = () => {
    if (dragIndex === null) return;
    setDragIndex(null);
    void commit("Tone curve");
  };

  const removePoint = (index: number) => {
    if (index === 0 || index === points.length - 1) return;
    setPoints(points.filter((_, i) => i !== index));
    void commit("Tone curve");
  };

  const curve = new MonotoneCurve(points.map((p) => ({ x: p.x / 255, y: p.y / 255 })));
  const path = Array.from({ length: 65 }, (_, i) => {
    const x = i / 64;
    const y = Math.min(1, Math.max(0, curve.evaluate(x)));
    return `${i === 0 ? "M" : "L"}${(x * SIZE).toFixed(1)},${((1 - y) * SIZE).toFixed(1)}`;
  }).join(" ");

  return (
    <div className="space-y-2">
      <Segmented label="Curve channel" options={CHANNELS} value={channel} onChange={setChannel} />
      <svg
        ref={svg}
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        className="aspect-square w-full touch-none rounded bg-black/40"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        data-testid="tone-curve"
        role="img"
        aria-label={`${channel} tone curve`}
      >
        {[0.25, 0.5, 0.75].map((t) => (
          <g key={t} stroke="#333" strokeWidth={1}>
            <line x1={t * SIZE} y1={0} x2={t * SIZE} y2={SIZE} />
            <line x1={0} y1={t * SIZE} x2={SIZE} y2={t * SIZE} />
          </g>
        ))}
        <line x1={0} y1={SIZE} x2={SIZE} y2={0} stroke="#444" strokeDasharray="3 3" />
        <path d={path} fill="none" stroke={STROKE[channel]} strokeWidth={1.5} />
        {points.map((p, i) => (
          <circle
            key={i}
            cx={(p.x / 255) * SIZE}
            cy={(1 - p.y / 255) * SIZE}
            r={4}
            fill={dragIndex === i ? STROKE[channel] : "#161617"}
            stroke={STROKE[channel]}
            strokeWidth={1.5}
            onDoubleClick={() => removePoint(i)}
          />
        ))}
      </svg>
      <p className="text-[10px] text-faint">Click to add a point · drag to move · double-click to remove</p>
    </div>
  );
}
