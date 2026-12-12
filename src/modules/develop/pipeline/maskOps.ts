import type { AiPlane, AiPlaneLookup } from "@/modules/ai/segmentTypes";
import type { AiTarget } from "@/modules/ai/targets";
import { decode, encode, luma, smoothstep, whiteBalanceGains, type Vec3 } from "../color";
import { isMaskActive, type ComponentMode, type Mask, type MaskComponent } from "../masks";
import { beginBrushFrame, rasterizeBrush } from "./brushRaster";
import { samplePlane, type Plane } from "./image";

/**
 * Mask evaluation and local adjustments, shared by both renderers (the GLSL in
 * gl/shaders.ts MASK_COMPONENT_SHADER and LOCAL_ADJUST_SHADER translates these functions).
 *
 * Masks are evaluated on the image that leaves the colour stage (so colour/luminance ranges see
 * the globally edited colours) and applied before sharpening, vignette and grain.
 */

/** AI selections are drawn like brush parts: a coverage plane in image space. */
export const COMPONENT_TYPE_IDS = { linear: 0, radial: 1, brush: 2, color: 3, luminance: 4, ai: 2 } as const;
/** "replace" is used for the first component of a mask. */
export const COMPONENT_MODE_IDS: Record<ComponentMode | "replace", number> = { replace: 0, add: 1, subtract: 2, intersect: 3 };

export interface ComponentParams {
  type: number;
  mode: number;
  invert: boolean;
  /** Type-specific parameters (see componentParams). */
  p0: [number, number, number, number];
  p1: [number, number, number, number];
  /** Coverage in image space (brush and AI components only). */
  brush: Plane | null;
  /** Identity of the brush plane contents; changes whenever the plane is redrawn. */
  brushVersion: string;
}

export interface LocalParams {
  /** Linear-light channel gains from temperature/tint. */
  wbGains: Vec3;
  exposure: number;
  contrast: number;
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  clarity: number;
  saturation: number;
}

export interface MaskRenderParams {
  components: ComponentParams[];
  invert: boolean;
  opacity: number;
  adjust: LocalParams;
  /** Show the mask as a coloured overlay (Develop preview only). */
  overlay: boolean;
}

/**
 * Converts one stored component into renderer parameters. `aspect` = source size / long side.
 * An AI component needs its plane from `ai`; without it the result is null (not computed yet).
 */
export function componentParams(c: MaskComponent, aspect: [number, number], first: boolean, ai?: AiPlaneLookup): ComponentParams | null {
  const base = {
    type: COMPONENT_TYPE_IDS[c.type],
    mode: COMPONENT_MODE_IDS[first ? "replace" : c.mode],
    invert: c.invert,
    brush: null as Plane | null,
    brushVersion: "",
    p1: [0, 0, 0, 0] as [number, number, number, number],
  };
  switch (c.type) {
    case "linear":
      return { ...base, p0: [c.x0 * aspect[0], c.y0 * aspect[1], c.x1 * aspect[0], c.y1 * aspect[1]] };
    case "radial": {
      const a = (c.angle * Math.PI) / 180;
      return { ...base, p0: [c.cx * aspect[0], c.cy * aspect[1], c.rx, c.ry], p1: [Math.cos(a), Math.sin(a), Math.max(0.001, c.feather / 100), 0] };
    }
    case "brush": {
      // A brush part without strokes covers nothing: share one tiny empty plane instead of a full one.
      if (c.strokes.length === 0) return { ...base, p0: [0, 0, 0, 0], brush: EMPTY_PLANE, brushVersion: "empty" };
      const raster = rasterizeBrush(c, aspect);
      return { ...base, p0: [0, 0, 0, 0], brush: raster.plane, brushVersion: raster.version };
    }
    case "color":
      return { ...base, p0: [c.sample[0], c.sample[1], c.sample[2], c.range / 100] };
    case "luminance":
      return { ...base, p0: [c.low / 100, c.high / 100, (c.smoothness / 100) * 0.3 + 0.001, 0] };
    case "ai": {
      const found = ai?.(c.target);
      return found ? { ...aiComponentParams(found), mode: base.mode, invert: base.invert } : null;
    }
  }
}

/** Renderer parameters of an AI selection on its own (first component, not inverted). */
export function aiComponentParams(found: AiPlane): ComponentParams {
  return {
    type: COMPONENT_TYPE_IDS.ai,
    mode: COMPONENT_MODE_IDS.replace,
    invert: false,
    p0: [0, 0, 0, 0],
    p1: [0, 0, 0, 0],
    brush: found.plane,
    brushVersion: found.version,
  };
}

const EMPTY_PLANE: Plane = { width: 1, height: 1, data: new Float32Array(1) };

export function localParams(mask: Mask): LocalParams {
  const a = mask.adjust;
  return {
    wbGains: whiteBalanceGains(a.temperature, a.tint),
    exposure: a.exposure,
    contrast: a.contrast / 100,
    highlights: a.highlights / 100,
    shadows: a.shadows / 100,
    whites: a.whites / 100,
    blacks: a.blacks / 100,
    clarity: a.clarity / 100,
    saturation: a.saturation / 100,
  };
}

/**
 * Renderer parameters of the masks that change something, plus the mask shown as an overlay
 * (`overlayMaskId`, preview only) even while its sliders are still at zero.
 *
 * A mask with an AI part whose plane `ai` does not have yet is left out (drawing it without that
 * part would show a different selection); its targets are listed in `aiPending`.
 */
export function buildMaskParams(
  masks: readonly Mask[] | undefined,
  aspect: [number, number],
  overlayMaskId?: string,
  ai?: AiPlaneLookup,
): { masks: MaskRenderParams[]; aiPending: AiTarget[] } {
  beginBrushFrame(); // brush planes used by this frame stay cached
  const pending = new Set<AiTarget>();
  const out: MaskRenderParams[] = [];
  for (const m of masks ?? []) {
    if (!(isMaskActive(m) || (m.id === overlayMaskId && m.components.length > 0))) continue;
    const components: ComponentParams[] = [];
    for (const [i, c] of m.components.entries()) {
      const p = componentParams(c, aspect, i === 0, ai);
      if (p) components.push(p);
      else if (c.type === "ai") pending.add(c.target);
    }
    if (components.length < m.components.length) continue;
    out.push({
      components,
      invert: m.invert,
      // The overlay shows the mask's shape even when it is hidden or at zero opacity.
      opacity: m.id === overlayMaskId && !(m.visible && m.opacity > 0) ? 1 : m.opacity / 100,
      adjust: m.visible ? localParams(m) : localParams({ ...m, adjust: { ...m.adjust, ...ZERO_ADJUST } }),
      overlay: m.id === overlayMaskId,
    });
  }
  return { masks: out, aiPending: [...pending] };
}

const ZERO_ADJUST = { temperature: 0, tint: 0, exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0, clarity: 0, saturation: 0 };

/** Normalised colour (chroma relative to brightness) used by colour-range masks. */
function chroma(r: number, g: number, b: number): Vec3 {
  const l = luma(r, g, b);
  const k = 1 / (l + 0.1);
  return [(r - l) * k, (g - l) * k, (b - l) * k];
}

/**
 * Weight (0..1) of one component at a pixel. (X, Y): position in aspect space (long side = 1);
 * (u, v): position normalised to the source (0..1); rgb: encoded colour of the pixel.
 */
export function componentWeight(c: ComponentParams, X: number, Y: number, u: number, v: number, rgb: Vec3): number {
  let w = 0;
  switch (c.type) {
    case 0: {
      const dx = c.p0[2] - c.p0[0];
      const dy = c.p0[3] - c.p0[1];
      const t = ((X - c.p0[0]) * dx + (Y - c.p0[1]) * dy) / Math.max(dx * dx + dy * dy, 1e-8);
      w = 1 - smoothstep(0, 1, t);
      break;
    }
    case 1: {
      const qx = X - c.p0[0];
      const qy = Y - c.p0[1];
      const rx = (c.p1[0] * qx + c.p1[1] * qy) / c.p0[2];
      const ry = (-c.p1[1] * qx + c.p1[0] * qy) / c.p0[3];
      w = 1 - smoothstep(1 - c.p1[2], 1, Math.hypot(rx, ry));
      break;
    }
    case 2:
      w = c.brush && u >= 0 && u <= 1 && v >= 0 && v <= 1 ? samplePlane(c.brush, u * c.brush.width, v * c.brush.height) : 0;
      break;
    case 3: {
      const a = chroma(rgb[0], rgb[1], rgb[2]);
      const s = chroma(c.p0[0], c.p0[1], c.p0[2]);
      const d = Math.hypot(a[0] - s[0], a[1] - s[1], a[2] - s[2]) + 0.5 * Math.abs(luma(rgb[0], rgb[1], rgb[2]) - luma(c.p0[0], c.p0[1], c.p0[2]));
      const r = c.p0[3];
      w = 1 - smoothstep(r * 0.4, r * 0.4 + 0.05 + r * 0.25, d);
      break;
    }
    case 4: {
      const l = Math.min(1, Math.max(0, luma(rgb[0], rgb[1], rgb[2])));
      w = smoothstep(c.p0[0] - c.p0[2], c.p0[0], l) * (1 - smoothstep(c.p0[1], c.p0[1] + c.p0[2], l));
      break;
    }
  }
  return c.invert ? 1 - w : w;
}

/** Combines the weight so far with the next component's weight. */
export function combineWeight(previous: number, weight: number, mode: number): number {
  switch (mode) {
    case 1:
      return Math.max(previous, weight);
    case 2:
      return previous * (1 - weight);
    case 3:
      return previous * weight;
    default:
      return weight;
  }
}

/** Final weight of a mask from its combined component weight. */
export function maskWeight(m: MaskRenderParams, combined: number): number {
  return (m.invert ? 1 - combined : combined) * m.opacity;
}

/** Overlay colour shown over the selected mask in Develop (preview only). */
export const OVERLAY_COLOR: Vec3 = [0.95, 0.15, 0.2];
export const OVERLAY_STRENGTH = 0.55;

/**
 * Applies a mask's local adjustment with weight w. Input/output encoded working RGB.
 * `blur` is the blurred luma used by Clarity (0 when Clarity is not used).
 */
export function localAdjust(input: Vec3, w: number, a: LocalParams, blur: number, overlay: boolean): Vec3 {
  if (w <= 0) return input;
  // White balance and exposure in linear light.
  const ev = Math.pow(2, a.exposure * w);
  let c: Vec3 = [
    encode(Math.max(0, decode(input[0]) * Math.pow(a.wbGains[0], w) * ev)),
    encode(Math.max(0, decode(input[1]) * Math.pow(a.wbGains[1], w) * ev)),
    encode(Math.max(0, decode(input[2]) * Math.pow(a.wbGains[2], w) * ev)),
  ];
  // Tone: one luminance offset from the tonal sliders, contrast and clarity.
  const l = luma(c[0], c[1], c[2]);
  let delta =
    a.highlights * 0.25 * smoothstep(0.45, 1, l) +
    a.shadows * 0.25 * (1 - smoothstep(0, 0.55, l)) +
    a.whites * 0.15 * smoothstep(0.7, 1, l) +
    a.blacks * 0.12 * (1 - smoothstep(0, 0.3, l)) +
    (l - 0.5) * a.contrast * 0.5;
  if (a.clarity !== 0) delta += (l - blur) * a.clarity * 1.2 * (0.3 + 2.8 * l * (1 - l));
  delta *= w;
  c = [c[0] + delta, c[1] + delta, c[2] + delta];
  if (a.saturation !== 0) {
    const l2 = luma(c[0], c[1], c[2]);
    const k = Math.max(0, 1 + a.saturation * w);
    c = [l2 + (c[0] - l2) * k, l2 + (c[1] - l2) * k, l2 + (c[2] - l2) * k];
  }
  if (overlay) {
    const t = OVERLAY_STRENGTH * w;
    c = [c[0] + (OVERLAY_COLOR[0] - c[0]) * t, c[1] + (OVERLAY_COLOR[1] - c[1]) * t, c[2] + (OVERLAY_COLOR[2] - c[2]) * t];
  }
  return c;
}
