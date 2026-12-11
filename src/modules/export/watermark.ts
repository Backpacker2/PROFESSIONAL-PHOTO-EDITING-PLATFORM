import type { Vec3 } from "@/modules/develop/color";
import type { Watermark } from "./output";
import type { WatermarkSettings } from "./settings";

/** Text box position for a watermark: margin of half the text height from the edges. */
export function watermarkLayout(
  width: number,
  height: number,
  textWidth: number,
  w: Pick<WatermarkSettings, "size" | "position">,
): { x: number; y: number; fontSize: number } {
  const fontSize = Math.max(6, Math.round((Math.min(width, height) * w.size) / 100));
  const margin = Math.round(fontSize / 2);
  const left = margin;
  const right = width - margin - textWidth;
  const top = margin;
  const bottom = height - margin - fontSize;
  switch (w.position) {
    case "topLeft":
      return { x: left, y: top, fontSize };
    case "topRight":
      return { x: right, y: top, fontSize };
    case "bottomLeft":
      return { x: left, y: bottom, fontSize };
    case "bottomRight":
      return { x: right, y: bottom, fontSize };
    case "center":
      return { x: Math.round((width - textWidth) / 2), y: Math.round((height - fontSize) / 2), fontSize };
  }
}

const FONT = "600 {size}px system-ui, -apple-system, 'Segoe UI', sans-serif";

/** Renders a text watermark into a coverage mask (browser only: uses OffscreenCanvas). */
export function renderWatermark(width: number, height: number, w: WatermarkSettings): Watermark | undefined {
  if (!w.enabled || !w.text.trim() || w.opacity <= 0) return undefined;
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D is not available for the watermark.");
  const probeSize = Math.max(6, Math.round((Math.min(width, height) * w.size) / 100));
  ctx.font = FONT.replace("{size}", String(probeSize));
  const { x, y, fontSize } = watermarkLayout(width, height, ctx.measureText(w.text).width, w);
  ctx.font = FONT.replace("{size}", String(fontSize));
  ctx.textBaseline = "top";
  ctx.fillStyle = "#fff";
  ctx.fillText(w.text, x, y);
  const pixels = ctx.getImageData(0, 0, width, height).data;
  const mask = new Float32Array(width * height);
  const opacity = w.opacity / 100;
  for (let i = 0; i < mask.length; i++) mask[i] = (pixels[i * 4 + 3] / 255) * opacity;
  const color: Vec3 = w.color === "white" ? [1, 1, 1] : [0, 0, 0];
  return { mask, color };
}
