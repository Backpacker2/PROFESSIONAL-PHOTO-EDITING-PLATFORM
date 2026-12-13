import { GlRenderer } from "./gl/glRenderer";
import { fitsGpu, planWindow, renderWindow, windowResultRect } from "./gl/windowRender";
import type { FloatImage } from "./pipeline/image";
import type { RenderParams } from "./pipeline/params";
import type { PixelRect } from "./pipeline/window";

/**
 * Develop's full-resolution detail: renders part of the output from the full-resolution source
 * (the preview is at most 2560 px), so zooming in shows the photo's own pixels. GPU only.
 */
export class DetailRenderer {
  private gl: GlRenderer;

  constructor(readonly canvas: HTMLCanvasElement) {
    this.gl = new GlRenderer(canvas);
  }

  /**
   * Renders the output pixels `rect` of `params` (built for `source`) and draws them on the
   * canvas, which takes their size. False when that part does not fit the GPU's texture limit.
   */
  render(source: FloatImage, proxy: FloatImage, params: RenderParams, rect: PixelRect): boolean {
    const plan = planWindow(params, source.width, source.height, rect);
    if (!fitsGpu(plan, this.gl.maxTextureSize)) return false;
    renderWindow(this.gl, source, proxy, params, plan);
    this.gl.present("srgb", windowResultRect(plan));
    return true;
  }

  dispose(): void {
    this.gl.dispose();
  }
}
