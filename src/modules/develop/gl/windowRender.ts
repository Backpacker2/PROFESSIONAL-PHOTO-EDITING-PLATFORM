import type { FloatImage } from "../pipeline/image";
import type { RenderParams } from "../pipeline/params";
import { retouchedRegion } from "../pipeline/retouchOps";
import { padWindow, tileGrid, windowPadding, windowSourceRect, type PixelRect } from "../pipeline/window";
import type { GlRenderer } from "./glRenderer";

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
 * Renders the padded window of a plan on the GPU: the source part it reads is uploaded (with the
 * retouch spots applied to it) and the window rendered. `proxy` is a small copy of the whole
 * image for image statistics. The result stays in `renderer` (read it with windowResultRect).
 */
export function renderWindow(renderer: GlRenderer, source: FloatImage, proxy: FloatImage, p: RenderParams, plan: WindowPlan): void {
  const part = retouchedRegion(source, p.retouch, plan.source);
  renderer.setSource(part, proxy, { origin: [plan.source.x, plan.source.y], fullSize: [source.width, source.height] });
  renderer.render(p, plan.padded);
}

/** Where the requested pixels lie in a rendered padded window. */
export function windowResultRect(plan: WindowPlan): PixelRect {
  return { x: plan.rect.x - plan.padded.x, y: plan.rect.y - plan.padded.y, width: plan.rect.width, height: plan.rect.height };
}

/**
 * Lets the browser handle queued events (a Cancel click, input) before the work goes on. A
 * message round trip rather than a timer: browsers throttle timers in hidden tabs (down to one
 * per second or per minute), which would stall an export left running in the background.
 */
function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });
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
  const out: FloatImage = { width: p.outWidth, height: p.outHeight, data: new Float32Array(p.outWidth * p.outHeight * 4) };
  const max = renderer.maxTextureSize;
  const pending = tileGrid(p.outWidth, p.outHeight, tile);
  while (pending.length > 0) {
    await yieldToBrowser();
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
    renderWindow(renderer, source, proxy, p, plan);
    const pixels = renderer.readEncodedWorking(windowResultRect(plan));
    for (let y = 0; y < rect.height; y++) out.data.set(pixels.data.subarray(y * rect.width * 4, (y + 1) * rect.width * 4), ((rect.y + y) * p.outWidth + rect.x) * 4);
  }
  return out;
}
