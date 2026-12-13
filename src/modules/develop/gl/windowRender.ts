import type { FloatImage } from "../pipeline/image";
import type { RenderParams } from "../pipeline/params";
import { applyRetouch } from "../pipeline/retouchOps";
import { padWindow, tileGrid, windowPadding, windowSourceRect, type PixelRect } from "../pipeline/window";
import type { GlRenderer } from "./glRenderer";

/** The pixels of `rect` from `image`, as a new image. */
export function cropImage(image: FloatImage, rect: PixelRect): FloatImage {
  const data = new Float32Array(rect.width * rect.height * 4);
  for (let y = 0; y < rect.height; y++) {
    const start = ((rect.y + y) * image.width + rect.x) * 4;
    data.set(image.data.subarray(start, start + rect.width * 4), y * rect.width * 4);
  }
  return { width: rect.width, height: rect.height, data };
}

/** What renderWindow needs to upload and render for one window of the output. */
export interface WindowPlan {
  /** The requested output pixels. */
  rect: PixelRect;
  /** `rect` with its margin: what is rendered. */
  padded: PixelRect;
  /** The source pixels the padded window reads. */
  source: PixelRect;
}

export function planWindow(p: RenderParams, srcWidth: number, srcHeight: number, rect: PixelRect): WindowPlan {
  const padded = padWindow(rect, windowPadding(p), p.outWidth, p.outHeight);
  return { rect, padded, source: windowSourceRect(p, srcWidth, srcHeight, padded) };
}

/**
 * Renders the output pixels of `rect` on the GPU: the source part the window reads is uploaded,
 * a padded window rendered and its middle read back. `retouched` is the whole source with the
 * retouch spots applied (retouchOps.applyRetouch), `proxy` a small copy for image statistics.
 * Leaves `renderer` holding that window's source and result.
 */
export function renderWindow(renderer: GlRenderer, retouched: FloatImage, proxy: FloatImage, p: RenderParams, plan: WindowPlan): FloatImage {
  const { rect, padded, source } = plan;
  renderer.setSource(cropImage(retouched, source), proxy, { origin: [source.x, source.y], fullSize: [retouched.width, retouched.height] });
  renderer.render(p, padded);
  return renderer.readEncodedWorking({ x: rect.x - padded.x, y: rect.y - padded.y, width: rect.width, height: rect.height });
}

/** True when a window plan fits the GPU's texture limit (the padded window and its source part). */
export function fitsGpu(plan: WindowPlan, maxTexture: number): boolean {
  return Math.max(plan.padded.width, plan.padded.height, plan.source.width, plan.source.height) <= maxTexture;
}

/**
 * Renders the whole output on the GPU in tiles of at most `tile` × `tile` pixels (smaller where
 * a tile's padded window or source part would exceed the texture limit), so images larger than
 * one GPU render can hold are rendered on the GPU too. The result equals a render in one piece.
 * Between tiles the main thread is given back, so the page stays responsive and Cancel works.
 */
export async function renderTiled(renderer: GlRenderer, source: FloatImage, proxy: FloatImage, p: RenderParams, tile: number, signal?: AbortSignal): Promise<FloatImage> {
  const retouched = applyRetouch(source, p.retouch);
  const out: FloatImage = { width: p.outWidth, height: p.outHeight, data: new Float32Array(p.outWidth * p.outHeight * 4) };
  const max = renderer.maxTextureSize;
  const pending = tileGrid(p.outWidth, p.outHeight, tile);
  while (pending.length > 0) {
    await new Promise((resolve) => setTimeout(resolve));
    signal?.throwIfAborted();
    const rect = pending.shift()!;
    const plan = planWindow(p, source.width, source.height, rect);
    if (!fitsGpu(plan, max)) {
      if (rect.width <= 64 && rect.height <= 64) throw new Error("A tile of this image does not fit the GPU texture limit.");
      // Split in four and try those.
      const half = Math.ceil(Math.max(rect.width, rect.height) / 2);
      pending.unshift(...tileGrid(rect.width, rect.height, half).map((r) => ({ ...r, x: r.x + rect.x, y: r.y + rect.y })));
      continue;
    }
    const pixels = renderWindow(renderer, retouched, proxy, p, plan);
    for (let y = 0; y < rect.height; y++) out.data.set(pixels.data.subarray(y * rect.width * 4, (y + 1) * rect.width * 4), ((rect.y + y) * p.outWidth + rect.x) * 4);
  }
  return out;
}
