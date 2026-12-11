"use client";

import { useEffect, useRef } from "react";
import type { Histogram as HistogramData } from "@/modules/develop/histogram";

/**
 * RGB histogram (additive overlay like Lightroom) with clipping indicators.
 * Counts are drawn on a square-root scale so dark/light tails stay visible.
 */
export function Histogram({ data, height = 96 }: { data: HistogramData | null; height?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const dpr = window.devicePixelRatio || 1;
    const width = el.clientWidth;
    el.width = Math.max(1, Math.round(width * dpr));
    el.height = Math.round(height * dpr);
    const ctx = el.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, el.width, el.height);
    if (!data || data.pixels === 0) return;

    let peak = 1;
    for (const channel of [data.red, data.green, data.blue]) {
      // Ignore the extreme bins for scaling so clipped pixels do not flatten the curve.
      for (let i = 1; i < 255; i++) peak = Math.max(peak, channel[i]);
    }
    const scale = (count: number) => Math.min(1, Math.sqrt(count / peak));
    ctx.globalCompositeOperation = "lighter";
    const draw = (channel: Uint32Array, color: string) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(0, el.height);
      for (let i = 0; i < 256; i++) ctx.lineTo((i / 255) * el.width, el.height - scale(channel[i]) * el.height);
      ctx.lineTo(el.width, el.height);
      ctx.closePath();
      ctx.fill();
    };
    draw(data.red, "rgba(220, 60, 60, 0.75)");
    draw(data.green, "rgba(60, 200, 80, 0.75)");
    draw(data.blue, "rgba(70, 110, 230, 0.75)");
    ctx.globalCompositeOperation = "source-over";
    // Luminance as an outline on top of the colour channels.
    ctx.strokeStyle = "rgba(235, 235, 240, 0.85)";
    ctx.lineWidth = Math.max(1, el.width / 300);
    ctx.beginPath();
    for (let i = 0; i < 256; i++) {
      const x = (i / 255) * el.width;
      const y = el.height - scale(data.luminance[i]) * el.height;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }, [data, height]);

  const pct = (v: number) => `${(v * 100).toFixed(v < 0.01 ? 2 : 1)} %`;
  return (
    <div className="space-y-1" data-testid="histogram">
      <canvas ref={canvas} className="block w-full rounded bg-black/40" style={{ height }} aria-label="Histogram" role="img" />
      <div className="flex justify-between text-[10px] text-faint tabular-nums">
        <span title="Pixels with a channel at pure black">{data ? `Shadows clipped ${pct(data.shadowClipping)}` : " "}</span>
        <span title="Pixels with a channel at pure white">{data ? `Highlights clipped ${pct(data.highlightClipping)}` : ""}</span>
      </div>
    </div>
  );
}
