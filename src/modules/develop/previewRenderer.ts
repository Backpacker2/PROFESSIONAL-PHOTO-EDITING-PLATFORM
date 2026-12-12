import { GlRenderer, isWebGlSupported } from "./gl/glRenderer";
import { encodedWorkingTo8, downscaleImage } from "./pipeline/convert";
import { renderCpu } from "./pipeline/cpuRenderer";
import type { FloatImage } from "./pipeline/image";
import type { RenderParams } from "./pipeline/params";

/**
 * Screen renderer for the develop view. Uses the WebGL2 pipeline when the device supports
 * float render targets, otherwise the CPU reference pipeline on a smaller copy (slower, but
 * every adjustment still works). Both draw into their own canvas element.
 */
export interface PreviewRenderer {
  readonly kind: "webgl" | "cpu";
  readonly canvas: HTMLCanvasElement;
  /** Long-side limit of the image this renderer works on. */
  readonly maxSize: number;
  /** Size of the image actually rendered (RenderContext.srcWidth/srcHeight must match it). */
  readonly sourceSize: [number, number];
  /** The image retouch spots are drawn on (the uploaded source at the renderer's size). */
  readonly retouchSource: FloatImage | null;
  setSource(image: FloatImage): void;
  /** Renders and draws to the canvas; the canvas is resized to the output size. */
  render(params: RenderParams): void;
  /** The last rendered frame as sRGB 8-bit RGBA (for the histogram). */
  readPixels(): { data: Uint8ClampedArray; width: number; height: number } | null;
  dispose(): void;
}

/** Long-side limit for the CPU fallback, so a render stays well under a second. */
export const CPU_PREVIEW_SIZE = 1024;
/** Long side of the small copy of the develop image used for statistics (Dehaze atmosphere). */
export const STATS_PROXY_SIZE = 512;

let glSupport: boolean | null = null;

/** Which renderer this device gets (cached; probing creates a throwaway WebGL context). */
export function previewRendererKind(): "webgl" | "cpu" {
  if (glSupport === null) glSupport = isWebGlSupported();
  return glSupport ? "webgl" : "cpu";
}

/**
 * Creates the renderer for `canvas`. A canvas can only ever hold one kind of context, so the
 * kind must be decided before the first getContext call (see previewRendererKind).
 */
export function createPreviewRenderer(canvas: HTMLCanvasElement, kind = previewRendererKind()): PreviewRenderer {
  return kind === "webgl" ? new GlPreview(canvas) : new CpuPreview(canvas);
}

class GlPreview implements PreviewRenderer {
  readonly kind = "webgl" as const;
  readonly maxSize: number;
  private gl: GlRenderer;
  sourceSize: [number, number] = [0, 0];
  retouchSource: FloatImage | null = null;

  constructor(readonly canvas: HTMLCanvasElement) {
    this.gl = new GlRenderer(canvas);
    const max = this.gl.gl.getParameter(this.gl.gl.MAX_TEXTURE_SIZE) as number;
    this.maxSize = Math.min(max, 4096);
  }

  setSource(image: FloatImage): void {
    const fitted = downscaleImage(image, this.maxSize);
    this.gl.setSource(fitted, downscaleImage(image, STATS_PROXY_SIZE));
    this.sourceSize = [fitted.width, fitted.height];
    this.retouchSource = fitted;
  }

  render(params: RenderParams): void {
    this.gl.render(params);
    this.gl.present("srgb");
  }

  readPixels() {
    const [width, height] = this.gl.resultSize;
    if (!width || !height) return null;
    return { data: this.gl.readOutput8("srgb"), width, height };
  }

  dispose(): void {
    // Frees textures and buffers. The WebGL context belongs to the canvas element: React can run
    // the creating effect twice on the same canvas (Strict Mode), so it is not force-lost here;
    // the browser releases it with the canvas.
    this.gl.dispose();
    this.retouchSource = null;
  }
}

class CpuPreview implements PreviewRenderer {
  readonly kind = "cpu" as const;
  readonly maxSize = CPU_PREVIEW_SIZE;
  private source: FloatImage | null = null;
  private proxy: FloatImage | null = null;
  private last: { data: Uint8ClampedArray; width: number; height: number } | null = null;
  sourceSize: [number, number] = [0, 0];

  constructor(readonly canvas: HTMLCanvasElement) {}

  get retouchSource(): FloatImage | null {
    return this.source;
  }

  setSource(image: FloatImage): void {
    this.source = downscaleImage(image, CPU_PREVIEW_SIZE);
    this.proxy = downscaleImage(image, STATS_PROXY_SIZE);
    this.sourceSize = [this.source.width, this.source.height];
  }

  render(params: RenderParams): void {
    if (!this.source) return;
    const out = renderCpu({ source: this.source, params, proxy: this.proxy ?? undefined });
    const data = encodedWorkingTo8(out, "srgb");
    this.canvas.width = out.width;
    this.canvas.height = out.height;
    const ctx = this.canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D is not available.");
    ctx.putImageData(new ImageData(new Uint8ClampedArray(data), out.width, out.height), 0, 0);
    this.last = { data, width: out.width, height: out.height };
  }

  readPixels() {
    return this.last;
  }

  dispose(): void {
    this.source = null;
    this.proxy = null;
    this.last = null;
  }
}
