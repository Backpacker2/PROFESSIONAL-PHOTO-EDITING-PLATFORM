/**
 * Browser entry for the GL/CPU consistency test. Bundled by tests/browser/bundle.ts and
 * injected into a blank page; exposes `window.engineCheck`.
 */
import { srgb8ToWorking, encodedWorkingTo8 } from "@/modules/develop/pipeline/convert";
import { renderCpu } from "@/modules/develop/pipeline/cpuRenderer";
import { buildRenderParams } from "@/modules/develop/pipeline/params";
import { GlRenderer, isWebGlSupported } from "@/modules/develop/gl/glRenderer";
import { renderTiled } from "@/modules/develop/gl/windowRender";
import { windowPadding } from "@/modules/develop/pipeline/window";
import { downscaleImage } from "@/modules/develop/pipeline/convert";
import type { AiPlaneLookup } from "@/modules/ai/segmentTypes";
import { defaultSettings, mergeSettings, type DeepPartial, type DevelopSettings } from "@/modules/develop/settings";

function testImage(width: number, height: number) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const t = x / (width - 1);
      if (y < height / 3) rgba.set([t * 255, t * 255, t * 255, 255], i);
      else if (y < (2 * height) / 3) {
        const h = t * 6;
        const c = [Math.abs(h - 3) - 1, 2 - Math.abs(h - 2), 2 - Math.abs(h - 4)].map((v) => Math.min(1, Math.max(0, v)));
        rgba.set([c[0] * 220 + 20, c[1] * 200 + 30, c[2] * 210 + 25, 255], i);
      } else {
        const n = ((x * 37 + y * 101) % 23) * 3;
        rgba.set([60 + t * 150 + n, 100 + n, 160 - t * 100 + n, 255], i);
      }
    }
  }
  return srgb8ToWorking(rgba, width, height);
}

/**
 * A stand-in AI selection for every target: a soft-edged ellipse left of centre, at a lower
 * resolution than the image (like real AI planes).
 */
function testAiPlanes(): AiPlaneLookup {
  const width = 64;
  const height = 48;
  const data = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const d = Math.hypot((x + 0.5 - 26) / 16, (y + 0.5 - 24) / 18);
      const t = Math.min(1, Math.max(0, (1.1 - d) / 0.25));
      data[y * width + x] = t * t * (3 - 2 * t);
    }
  }
  const plane = { width, height, data };
  return (target) => ({ plane, version: `test:${target}` });
}

export interface CheckResult {
  name: string;
  maxDiff: number;
  meanDiff: number;
  width: number;
  height: number;
  /** Output pixel "x,y" with the largest difference (for debugging). */
  worstPixel: string;
  /**
   * Largest difference (in 1/255) of the raw renderer output: alpha, and colour premultiplied by
   * alpha, compared in full where both are transparent (the displayed image does not show those).
   */
  rawMaxDiff: number;
}

function check(
  variants: Record<string, DeepPartial<DevelopSettings>>,
  width = 96,
  height = 64,
): CheckResult[] | string {
  if (!isWebGlSupported()) return "WebGL2 with float render targets is not available";
  const img = testImage(width, height);
  const canvas = document.createElement("canvas");
  const gl = new GlRenderer(canvas);
  gl.setSource(img);
  const ai = testAiPlanes();
  const results: CheckResult[] = [];
  for (const [name, patch] of Object.entries(variants)) {
    const settings = mergeSettings(defaultSettings(), patch);
    const params = buildRenderParams(settings, {
      isRaw: name.includes("raw"),
      srcWidth: img.width,
      srcHeight: img.height,
      fullWidth: img.width,
      fullHeight: img.height,
      ai,
    });
    const cpuRaw = renderCpu({ source: img, params });
    const cpu = encodedWorkingTo8(cpuRaw, "srgb");
    gl.render(params);
    const gpu = gl.readOutput8("srgb");
    const gpuRaw = gl.readEncodedWorking().data;
    // Colours as they add up when composited (premultiplied by alpha); where both are transparent
    // (alpha below 1e-3) they must match in full: both black.
    let rawMax = 0;
    const clamp = (v: number) => Math.min(1, Math.max(0, v));
    for (let p = 0; p < gpuRaw.length / 4; p++) {
      const ac = clamp(cpuRaw.data[p * 4 + 3]);
      const ag = clamp(gpuRaw[p * 4 + 3]);
      const transparent = Math.max(ac, ag) < 1e-3;
      rawMax = Math.max(rawMax, Math.abs(ac - ag) * 255);
      for (let c = 0; c < 3; c++) {
        const vc = clamp(cpuRaw.data[p * 4 + c]) * (transparent ? 1 : ac);
        const vg = clamp(gpuRaw[p * 4 + c]) * (transparent ? 1 : ag);
        rawMax = Math.max(rawMax, Math.abs(vc - vg) * 255);
      }
    }
    let max = 0;
    let maxAt = 0;
    let sum = 0;
    for (let i = 0; i < cpu.length; i++) {
      if (i % 4 === 3) continue;
      const d = Math.abs(cpu[i] - gpu[i]);
      if (d > max) {
        max = d;
        maxAt = i;
      }
      sum += d;
    }
    const pixel = Math.floor(maxAt / 4);
    results.push({
      name,
      maxDiff: max,
      meanDiff: sum / ((cpu.length / 4) * 3),
      width: params.outWidth,
      height: params.outHeight,
      worstPixel: `${pixel % params.outWidth},${Math.floor(pixel / params.outWidth)}`,
      rawMaxDiff: rawMax,
    });
  }
  gl.dispose();
  return results;
}

export interface TileCheckResult {
  name: string;
  width: number;
  height: number;
  tiles: number;
  /** Margin each window is rendered with. */
  padding: number;
  /** Largest and mean difference between the tiled and the one-piece GPU render, in 1/255. */
  maxDiff: number;
  meanDiff: number;
  worstPixel: string;
}

/** Renders every variant on the GPU in one piece and in `tile` × `tile` windows, and compares them. */
async function tileCheck(variants: Record<string, DeepPartial<DevelopSettings>>, width: number, height: number, tile: number): Promise<TileCheckResult[] | string> {
  if (!isWebGlSupported()) return "WebGL2 with float render targets is not available";
  const img = testImage(width, height);
  const proxy = downscaleImage(img, 64);
  const whole = new GlRenderer(document.createElement("canvas"));
  const tiled = new GlRenderer(document.createElement("canvas"));
  whole.setSource(img, proxy);
  const ai = testAiPlanes();
  const results: TileCheckResult[] = [];
  for (const [name, patch] of Object.entries(variants)) {
    const settings = mergeSettings(defaultSettings(), patch);
    const params = buildRenderParams(settings, { isRaw: false, srcWidth: img.width, srcHeight: img.height, fullWidth: img.width, fullHeight: img.height, ai });
    whole.render(params);
    const a = whole.readEncodedWorking().data;
    const b = (await renderTiled(tiled, img, proxy, params, tile)).data;
    let max = 0;
    let maxAt = 0;
    let sum = 0;
    for (let i = 0; i < a.length; i++) {
      const d = Math.abs(a[i] - b[i]) * 255;
      if (!(d <= max)) {
        max = Number.isNaN(d) ? Infinity : d;
        maxAt = i;
      }
      if (Number.isFinite(d)) sum += d;
    }
    const pixel = Math.floor(maxAt / 4);
    results.push({
      name,
      width: params.outWidth,
      height: params.outHeight,
      tiles: Math.ceil(params.outWidth / tile) * Math.ceil(params.outHeight / tile),
      padding: windowPadding(params),
      maxDiff: max,
      meanDiff: sum / a.length,
      worstPixel: `${pixel % params.outWidth},${Math.floor(pixel / params.outWidth)}`,
    });
  }
  whole.dispose();
  tiled.dispose();
  return results;
}

/**
 * Starts a tiled render and aborts it right after the call returns: a render that hands the main
 * thread back before each tile sees the abort before its first tile, one that runs on without
 * handing it back finishes anyway. Returns what happened.
 */
async function tileCancelCheck(): Promise<"aborted" | "finished" | string> {
  if (!isWebGlSupported()) return "WebGL2 with float render targets is not available";
  const img = testImage(160, 120);
  const renderer = new GlRenderer(document.createElement("canvas"));
  const params = buildRenderParams(defaultSettings(), { isRaw: false, srcWidth: img.width, srcHeight: img.height, fullWidth: img.width, fullHeight: img.height });
  const controller = new AbortController();
  try {
    const rendering = renderTiled(renderer, img, downscaleImage(img, 64), params, 40, controller.signal);
    controller.abort();
    await rendering;
    return "finished";
  } catch (e) {
    return e instanceof DOMException && e.name === "AbortError" ? "aborted" : String(e);
  } finally {
    renderer.dispose();
  }
}

const globals = window as unknown as { engineCheck: typeof check; tileCheck: typeof tileCheck; tileCancelCheck: typeof tileCancelCheck };
globals.engineCheck = check;
globals.tileCheck = tileCheck;
globals.tileCancelCheck = tileCancelCheck;
