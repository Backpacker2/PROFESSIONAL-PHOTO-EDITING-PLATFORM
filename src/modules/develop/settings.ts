/**
 * Develop settings: the complete, serialisable description of a global edit.
 *
 * Ranges deliberately follow Lightroom's Process Version 2012+ conventions so that
 * imported presets map onto these fields without rescaling wherever possible.
 * All values are plain numbers/booleans so the object can be stored as JSON.
 */

import { sanitizeMasks, type Mask } from "./masks";
import { sanitizeRetouch, type RetouchSpot } from "./retouch";
import { sanitizePointColors, type PointColor } from "./pointColor";

export const COLOR_BANDS = ["red", "orange", "yellow", "green", "aqua", "blue", "purple", "magenta"] as const;
export type ColorBand = (typeof COLOR_BANDS)[number];

/** A tone curve point in Lightroom's 0..255 coordinate space. */
export interface CurvePoint {
  x: number;
  y: number;
}

export interface HslAdjustment {
  /** -100..100 → shifts hue by up to ±30° (each band reaches its neighbours, see BAND_HUE_REACH in pipeline/params.ts). */
  hue: number;
  /** -100..100 */
  saturation: number;
  /** -100..100 */
  luminance: number;
}

export interface GradeWheel {
  /** 0..360 degrees */
  hue: number;
  /** 0..100 */
  saturation: number;
  /** -100..100 */
  luminance: number;
}

export type WhiteBalanceMode = "asShot" | "auto" | "custom";
/** What happens behind the AI-selected subject (see pipeline/background.ts). */
export type BackgroundMode = "keep" | "remove" | "color" | "blur";
export const BACKGROUND_MODES: readonly BackgroundMode[] = ["keep", "remove", "color", "blur"];
/** The AI selection kept in front: the main subject (people, animals, objects) or people only. */
export type BackgroundSubject = "subject" | "person";
export const BACKGROUND_SUBJECTS: readonly BackgroundSubject[] = ["subject", "person"];
export type CropAspect = "free" | "original" | "1:1" | "3:2" | "4:5" | "16:9" | "9:16" | "custom";

export interface DevelopSettings {
  /** Name of the colour profile (see profiles.ts). Kept separate from presets on purpose. */
  profile: string;
  /** 0..200, strength of the creative profile look. */
  profileAmount: number;

  whiteBalance: {
    mode: WhiteBalanceMode;
    /** Shift relative to the as-shot white balance, -100..100 (Lightroom "incremental" scale). */
    temperature: number;
    /** -100..100 */
    tint: number;
  };

  light: {
    /** EV, -5..5 */
    exposure: number;
    /** -100..100 */
    contrast: number;
    highlights: number;
    shadows: number;
    whites: number;
    blacks: number;
  };

  toneCurve: {
    /** Parametric region adjustments, -100..100 */
    highlights: number;
    lights: number;
    darks: number;
    shadows: number;
    /** Region split points, 0..100 (Lightroom defaults 25/50/75). */
    shadowSplit: number;
    midtoneSplit: number;
    highlightSplit: number;
    /** Point curves in 0..255 space. Identity = [{0,0},{255,255}]. */
    master: CurvePoint[];
    red: CurvePoint[];
    green: CurvePoint[];
    blue: CurvePoint[];
  };

  color: {
    /** -100..100 */
    vibrance: number;
    /** -100..100 */
    saturation: number;
  };

  colorMixer: Record<ColorBand, HslAdjustment>;
  /** Point Color swatches (at most MAX_POINT_COLORS), applied after the Color Mixer. */
  pointColors: PointColor[];

  blackAndWhite: {
    enabled: boolean;
    /** Per-band grey mix, -100..100. */
    mix: Record<ColorBand, number>;
  };

  colorGrading: {
    shadows: GradeWheel;
    midtones: GradeWheel;
    highlights: GradeWheel;
    global: GradeWheel;
    /** 0..100, overlap of the three tonal ranges. */
    blending: number;
    /** -100..100, shifts the split between shadows and highlights. */
    balance: number;
  };

  effects: {
    /** -100..100 */
    texture: number;
    clarity: number;
    dehaze: number;
    vignette: {
      /** -100..100 (negative darkens) */
      amount: number;
      /** 0..100 */
      midpoint: number;
      /** -100..100 */
      roundness: number;
      /** 0..100 */
      feather: number;
      /** 0..100, protects highlights inside a dark vignette. */
      highlights: number;
    };
    grain: {
      /** 0..100 */
      amount: number;
      /** 0..100 */
      size: number;
      /** 0..100 */
      roughness: number;
    };
  };

  /** Creative Studio looks, applied after local adjustments and before sharpening, vignette and grain. */
  creative: {
    /** Bloom: highlights spread a soft glow. 0..100 each. */
    glow: { amount: number; threshold: number; size: number };
    /** Red-orange fringe around bright areas, as from film's anti-halation layer missing. 0..100. */
    halation: { amount: number; size: number };
    /** Diffusion: a blurred copy lightens the image (dreamy, lower micro-contrast). 0..100. */
    softFocus: { amount: number; size: number };
    /** Coloured light washing in from one edge. Hue 0..360°, angle 0..360° (0: from the right). */
    lightLeak: { amount: number; hue: number; angle: number };
    /** Lens flare: a bright core, halo and ring at (x, y), 0..100 % of the frame. */
    flare: { amount: number; x: number; y: number };
    /** Two-colour toning: shadows toward one hue, highlights toward another. Hues 0..360°. */
    duotone: { amount: number; shadowHue: number; highlightHue: number };
    /**
     * Tilt-shift (miniature look): a sharp band at `angle`° (0: horizontal), blurring more with
     * distance from it. Position: where the band crosses the frame, across the band (at 0°: % of
     * the height; at 90°: % of the width). Amount: the strongest blur; width: the sharp band's
     * thickness. 0..100, angle 0..180°.
     */
    tiltShift: { amount: number; position: number; angle: number; width: number };
  };

  detail: {
    sharpening: {
      /** 0..150 */
      amount: number;
      /** 0.5..3.0 px */
      radius: number;
      /** 0..100 */
      detail: number;
      /** 0..100, restricts sharpening to edges. */
      masking: number;
    };
    noiseReduction: {
      /** 0..100 */
      luminance: number;
      luminanceDetail: number;
      luminanceContrast: number;
      /** 0..100 */
      color: number;
      colorDetail: number;
      colorSmoothness: number;
    };
  };

  optics: {
    /** When true, use the embedded/known lens profile values below. */
    lensProfile: boolean;
    /** -100..100, positive corrects barrel distortion. */
    distortion: number;
    /** -100..100, positive brightens corners (lens vignetting correction). */
    vignetting: number;
    /** 0..100 pixel-level lateral CA correction (auto when > 0). */
    chromaticAberration: number;
    /** -100..100 manual red/cyan and blue/yellow fringe shift. */
    caRedCyan: number;
    caBlueYellow: number;
  };

  /** Camera calibration: shifts the primaries of the colour pipeline. All -100..100. */
  calibration: {
    shadowTint: number;
    redHue: number;
    redSaturation: number;
    greenHue: number;
    greenSaturation: number;
    blueHue: number;
    blueSaturation: number;
  };

  geometry: {
    /** -100..100 keystone corrections */
    vertical: number;
    horizontal: number;
    /** -10..10 degrees */
    rotate: number;
    /** 50..150 % */
    scale: number;
    /** -100..100 */
    aspect: number;
    /** -100..100 % offsets */
    offsetX: number;
    offsetY: number;
  };

  crop: {
    /** Normalised crop rectangle in rotated-image space, 0..1. */
    left: number;
    top: number;
    right: number;
    bottom: number;
    /** Straighten angle in degrees, -45..45. */
    angle: number;
    aspect: CropAspect;
  };

  /** Local adjustments (see masks.ts), applied in order. */
  masks: Mask[];

  /**
   * Background removal or replacement behind an AI selection, applied after every other stage.
   * "remove" makes the background transparent (PNG, TIFF and WebP keep it; JPEG gets white).
   */
  background: {
    mode: BackgroundMode;
    subject: BackgroundSubject;
    /** Replacement colour for "color", sRGB "#rrggbb". */
    color: string;
    /** 0..100, strength of the blur for "blur". */
    blur: number;
  };

  /** Spot healing, cloning and red-eye correction (see retouch.ts), applied in order. */
  retouch: RetouchSpot[];
}

/** Identity curve, as Lightroom writes it ("0, 0", "255, 255"). */
export const IDENTITY_CURVE: readonly CurvePoint[] = Object.freeze([
  { x: 0, y: 0 },
  { x: 255, y: 255 },
]);

function bandRecord<T>(make: () => T): Record<ColorBand, T> {
  return Object.fromEntries(COLOR_BANDS.map((b) => [b, make()])) as Record<ColorBand, T>;
}

/** Returns a fresh default settings object (no edit applied). */
export function defaultSettings(): DevelopSettings {
  return {
    profile: "standard",
    profileAmount: 100,
    whiteBalance: { mode: "asShot", temperature: 0, tint: 0 },
    light: { exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0 },
    toneCurve: {
      highlights: 0,
      lights: 0,
      darks: 0,
      shadows: 0,
      shadowSplit: 25,
      midtoneSplit: 50,
      highlightSplit: 75,
      master: IDENTITY_CURVE.map((p) => ({ ...p })),
      red: IDENTITY_CURVE.map((p) => ({ ...p })),
      green: IDENTITY_CURVE.map((p) => ({ ...p })),
      blue: IDENTITY_CURVE.map((p) => ({ ...p })),
    },
    color: { vibrance: 0, saturation: 0 },
    colorMixer: bandRecord(() => ({ hue: 0, saturation: 0, luminance: 0 })),
    pointColors: [],
    blackAndWhite: { enabled: false, mix: bandRecord(() => 0) },
    colorGrading: {
      shadows: { hue: 0, saturation: 0, luminance: 0 },
      midtones: { hue: 0, saturation: 0, luminance: 0 },
      highlights: { hue: 0, saturation: 0, luminance: 0 },
      global: { hue: 0, saturation: 0, luminance: 0 },
      blending: 50,
      balance: 0,
    },
    effects: {
      texture: 0,
      clarity: 0,
      dehaze: 0,
      vignette: { amount: 0, midpoint: 50, roundness: 0, feather: 50, highlights: 0 },
      grain: { amount: 0, size: 25, roughness: 50 },
    },
    creative: {
      glow: { amount: 0, threshold: 70, size: 50 },
      halation: { amount: 0, size: 40 },
      softFocus: { amount: 0, size: 50 },
      lightLeak: { amount: 0, hue: 25, angle: 0 },
      flare: { amount: 0, x: 75, y: 25 },
      duotone: { amount: 0, shadowHue: 220, highlightHue: 40 },
      tiltShift: { amount: 0, position: 55, angle: 0, width: 20 },
    },
    detail: {
      sharpening: { amount: 0, radius: 1.0, detail: 25, masking: 0 },
      noiseReduction: {
        luminance: 0,
        luminanceDetail: 50,
        luminanceContrast: 0,
        color: 0,
        colorDetail: 50,
        colorSmoothness: 50,
      },
    },
    optics: {
      lensProfile: false,
      distortion: 0,
      vignetting: 0,
      chromaticAberration: 0,
      caRedCyan: 0,
      caBlueYellow: 0,
    },
    calibration: {
      shadowTint: 0,
      redHue: 0,
      redSaturation: 0,
      greenHue: 0,
      greenSaturation: 0,
      blueHue: 0,
      blueSaturation: 0,
    },
    geometry: { vertical: 0, horizontal: 0, rotate: 0, scale: 100, aspect: 0, offsetX: 0, offsetY: 0 },
    crop: { left: 0, top: 0, right: 1, bottom: 1, angle: 0, aspect: "original" },
    masks: [],
    background: { mode: "keep", subject: "subject", color: "#ffffff", blur: 50 },
    retouch: [],
  };
}

/**
 * Default settings for RAW files. Like other RAW developers, RAW data gets light capture
 * sharpening and colour noise reduction by default; JPEG/PNG/TIFF files are already processed.
 */
export function defaultSettingsFor(isRaw: boolean): DevelopSettings {
  const settings = defaultSettings();
  if (isRaw) {
    settings.detail.sharpening.amount = 40;
    settings.detail.noiseReduction.color = 25;
  }
  return settings;
}

/**
 * The "before" state shown by before/after views: the unedited look, but with the photo's own
 * crop and geometry, so both sides frame the same part of the photo (as in Lightroom).
 */
export function beforeSettings(settings: DevelopSettings, isRaw: boolean): DevelopSettings {
  const before = defaultSettingsFor(isRaw);
  before.crop = { ...settings.crop };
  before.geometry = { ...settings.geometry };
  return before;
}

/** Deep clone using structured cloning (settings are plain JSON data). */
export function cloneSettings(settings: DevelopSettings): DevelopSettings {
  return structuredClone(settings);
}

/** Numeric range metadata used by sliders, clamping and preset conversion. */
export interface Range {
  min: number;
  max: number;
  step: number;
}

/**
 * Slider ranges by dotted path. Paths that are not listed here are not numeric sliders.
 * The UI uses this table to build sliders, and `clampSettings` uses it to keep values valid.
 */
export const RANGES: Record<string, Range> = {
  profileAmount: { min: 0, max: 200, step: 1 },
  "whiteBalance.temperature": { min: -100, max: 100, step: 1 },
  "whiteBalance.tint": { min: -100, max: 100, step: 1 },
  "light.exposure": { min: -5, max: 5, step: 0.01 },
  "light.contrast": { min: -100, max: 100, step: 1 },
  "light.highlights": { min: -100, max: 100, step: 1 },
  "light.shadows": { min: -100, max: 100, step: 1 },
  "light.whites": { min: -100, max: 100, step: 1 },
  "light.blacks": { min: -100, max: 100, step: 1 },
  "toneCurve.highlights": { min: -100, max: 100, step: 1 },
  "toneCurve.lights": { min: -100, max: 100, step: 1 },
  "toneCurve.darks": { min: -100, max: 100, step: 1 },
  "toneCurve.shadows": { min: -100, max: 100, step: 1 },
  "toneCurve.shadowSplit": { min: 10, max: 70, step: 1 },
  "toneCurve.midtoneSplit": { min: 20, max: 80, step: 1 },
  "toneCurve.highlightSplit": { min: 30, max: 90, step: 1 },
  "color.vibrance": { min: -100, max: 100, step: 1 },
  "color.saturation": { min: -100, max: 100, step: 1 },
  "colorGrading.blending": { min: 0, max: 100, step: 1 },
  "colorGrading.balance": { min: -100, max: 100, step: 1 },
  "background.blur": { min: 0, max: 100, step: 1 },
  "creative.glow.amount": { min: 0, max: 100, step: 1 },
  "creative.glow.threshold": { min: 0, max: 100, step: 1 },
  "creative.glow.size": { min: 0, max: 100, step: 1 },
  "creative.halation.amount": { min: 0, max: 100, step: 1 },
  "creative.halation.size": { min: 0, max: 100, step: 1 },
  "creative.softFocus.amount": { min: 0, max: 100, step: 1 },
  "creative.softFocus.size": { min: 0, max: 100, step: 1 },
  "creative.lightLeak.amount": { min: 0, max: 100, step: 1 },
  "creative.lightLeak.hue": { min: 0, max: 360, step: 1 },
  "creative.lightLeak.angle": { min: 0, max: 360, step: 1 },
  "creative.flare.amount": { min: 0, max: 100, step: 1 },
  "creative.flare.x": { min: 0, max: 100, step: 1 },
  "creative.flare.y": { min: 0, max: 100, step: 1 },
  "creative.duotone.amount": { min: 0, max: 100, step: 1 },
  "creative.duotone.shadowHue": { min: 0, max: 360, step: 1 },
  "creative.duotone.highlightHue": { min: 0, max: 360, step: 1 },
  "creative.tiltShift.amount": { min: 0, max: 100, step: 1 },
  "creative.tiltShift.position": { min: 0, max: 100, step: 1 },
  "creative.tiltShift.angle": { min: 0, max: 180, step: 1 },
  "creative.tiltShift.width": { min: 0, max: 100, step: 1 },
  "effects.texture": { min: -100, max: 100, step: 1 },
  "effects.clarity": { min: -100, max: 100, step: 1 },
  "effects.dehaze": { min: -100, max: 100, step: 1 },
  "effects.vignette.amount": { min: -100, max: 100, step: 1 },
  "effects.vignette.midpoint": { min: 0, max: 100, step: 1 },
  "effects.vignette.roundness": { min: -100, max: 100, step: 1 },
  "effects.vignette.feather": { min: 0, max: 100, step: 1 },
  "effects.vignette.highlights": { min: 0, max: 100, step: 1 },
  "effects.grain.amount": { min: 0, max: 100, step: 1 },
  "effects.grain.size": { min: 0, max: 100, step: 1 },
  "effects.grain.roughness": { min: 0, max: 100, step: 1 },
  "detail.sharpening.amount": { min: 0, max: 150, step: 1 },
  "detail.sharpening.radius": { min: 0.5, max: 3, step: 0.1 },
  "detail.sharpening.detail": { min: 0, max: 100, step: 1 },
  "detail.sharpening.masking": { min: 0, max: 100, step: 1 },
  "detail.noiseReduction.luminance": { min: 0, max: 100, step: 1 },
  "detail.noiseReduction.luminanceDetail": { min: 0, max: 100, step: 1 },
  "detail.noiseReduction.luminanceContrast": { min: 0, max: 100, step: 1 },
  "detail.noiseReduction.color": { min: 0, max: 100, step: 1 },
  "detail.noiseReduction.colorDetail": { min: 0, max: 100, step: 1 },
  "detail.noiseReduction.colorSmoothness": { min: 0, max: 100, step: 1 },
  "optics.distortion": { min: -100, max: 100, step: 1 },
  "optics.vignetting": { min: -100, max: 100, step: 1 },
  "optics.chromaticAberration": { min: 0, max: 100, step: 1 },
  "optics.caRedCyan": { min: -100, max: 100, step: 1 },
  "optics.caBlueYellow": { min: -100, max: 100, step: 1 },
  "calibration.shadowTint": { min: -100, max: 100, step: 1 },
  "calibration.redHue": { min: -100, max: 100, step: 1 },
  "calibration.redSaturation": { min: -100, max: 100, step: 1 },
  "calibration.greenHue": { min: -100, max: 100, step: 1 },
  "calibration.greenSaturation": { min: -100, max: 100, step: 1 },
  "calibration.blueHue": { min: -100, max: 100, step: 1 },
  "calibration.blueSaturation": { min: -100, max: 100, step: 1 },
  "geometry.vertical": { min: -100, max: 100, step: 1 },
  "geometry.horizontal": { min: -100, max: 100, step: 1 },
  "geometry.rotate": { min: -10, max: 10, step: 0.1 },
  "geometry.scale": { min: 50, max: 150, step: 1 },
  "geometry.aspect": { min: -100, max: 100, step: 1 },
  "geometry.offsetX": { min: -100, max: 100, step: 0.1 },
  "geometry.offsetY": { min: -100, max: 100, step: 0.1 },
  "crop.angle": { min: -45, max: 45, step: 0.1 },
  "crop.left": { min: 0, max: 1, step: 0.001 },
  "crop.top": { min: 0, max: 1, step: 0.001 },
  "crop.right": { min: 0, max: 1, step: 0.001 },
  "crop.bottom": { min: 0, max: 1, step: 0.001 },
};

const HSL_RANGE: Range = { min: -100, max: 100, step: 1 };
for (const band of COLOR_BANDS) {
  RANGES[`colorMixer.${band}.hue`] = HSL_RANGE;
  RANGES[`colorMixer.${band}.saturation`] = HSL_RANGE;
  RANGES[`colorMixer.${band}.luminance`] = HSL_RANGE;
  RANGES[`blackAndWhite.mix.${band}`] = HSL_RANGE;
}
for (const wheel of ["shadows", "midtones", "highlights", "global"]) {
  RANGES[`colorGrading.${wheel}.hue`] = { min: 0, max: 360, step: 1 };
  RANGES[`colorGrading.${wheel}.saturation`] = { min: 0, max: 100, step: 1 };
  RANGES[`colorGrading.${wheel}.luminance`] = { min: -100, max: 100, step: 1 };
}

/** Keys that would reach Object.prototype; never valid in settings paths or patches. */
const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"]);

/** Reads a value by dotted path, e.g. `getPath(s, "light.exposure")`. Only own properties are read. */
export function getPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const key of path.split(".")) {
    if (cur === null || typeof cur !== "object" || !Object.hasOwn(cur, key)) return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

/** Writes a value by dotted path, mutating `obj`. Intermediate objects must exist. */
export function setPath(obj: object, path: string, value: unknown): void {
  const keys = path.split(".");
  if (keys.some((k) => FORBIDDEN_KEYS.has(k))) throw new Error(`Invalid settings path: ${path}`);
  let cur = obj as Record<string, unknown>;
  for (let i = 0; i < keys.length - 1; i++) {
    const next = cur[keys[i]];
    if (next === null || typeof next !== "object") {
      throw new Error(`Invalid settings path: ${path}`);
    }
    cur = next as Record<string, unknown>;
  }
  cur[keys[keys.length - 1]] = value;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Clamps every numeric slider into its valid range. Returns a new object. */
export function clampSettings(settings: DevelopSettings): DevelopSettings {
  const out = cloneSettings(settings);
  for (const [path, range] of Object.entries(RANGES)) {
    const v = getPath(out, path);
    if (typeof v === "number") {
      setPath(out, path, Number.isFinite(v) ? clamp(v, range.min, range.max) : 0);
    }
  }
  return out;
}

/** True when the point curve is the identity line. */
export function isIdentityCurve(points: readonly CurvePoint[]): boolean {
  return points.every((p) => Math.abs(p.x - p.y) < 1e-6);
}

/**
 * Deep-merges a partial settings object onto a base. Arrays (curves) are replaced, not merged.
 * Used by presets and masks to apply only the values they define.
 */
export function mergeSettings(base: DevelopSettings, patch: DeepPartial<DevelopSettings>): DevelopSettings {
  const out = cloneSettings(base);
  deepAssign(out as unknown as Record<string, unknown>, patch as Record<string, unknown>);
  return out;
}

export type DeepPartial<T> = T extends (infer U)[]
  ? U[]
  : T extends object
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T;

/**
 * Maximum control points of a point curve. The preset importer uses the same limit, so a curve
 * that was imported always survives a save/reload round trip.
 */
export const MAX_CURVE_POINTS = 1024;

/**
 * Validates an untrusted settings patch (from a preset file) against the settings schema:
 * only keys that exist in DevelopSettings are kept, each with the right type (finite numbers,
 * booleans, strings, well-formed curves). Everything else is dropped, so a crafted file cannot
 * inject unknown keys, prototype keys or wrong types into the pipeline.
 */
export function sanitizeSettingsPatch(input: unknown): DeepPartial<DevelopSettings> {
  const out = (sanitizeAgainst(input, defaultSettings()) as DeepPartial<DevelopSettings> | undefined) ?? {};
  // Masks, retouch spots and point colours are lists of objects, not curves: they have their own validation.
  delete out.masks;
  delete out.retouch;
  delete out.pointColors;
  if (input && typeof input === "object" && Object.hasOwn(input, "masks")) out.masks = sanitizeMasks((input as { masks: unknown }).masks);
  if (input && typeof input === "object" && Object.hasOwn(input, "retouch")) out.retouch = sanitizeRetouch((input as { retouch: unknown }).retouch);
  if (input && typeof input === "object" && Object.hasOwn(input, "pointColors")) out.pointColors = sanitizePointColors((input as { pointColors: unknown }).pointColors);
  // Strings are only type-checked above; the background's choices are checked against their lists.
  const bg = out.background;
  if (bg) {
    if (bg.mode !== undefined && !BACKGROUND_MODES.includes(bg.mode)) delete bg.mode;
    if (bg.subject !== undefined && !BACKGROUND_SUBJECTS.includes(bg.subject)) delete bg.subject;
    if (bg.color !== undefined && !isHexColor(bg.color)) delete bg.color;
  }
  return out;
}

function sanitizeAgainst(input: unknown, template: unknown): unknown {
  if (Array.isArray(template)) {
    if (!Array.isArray(input) || input.length > MAX_CURVE_POINTS) return undefined;
    const points = input.filter(
      (p): p is CurvePoint =>
        p !== null && typeof p === "object" && Number.isFinite((p as CurvePoint).x) && Number.isFinite((p as CurvePoint).y),
    );
    return points.length === input.length ? points.map((p) => ({ x: p.x, y: p.y })) : undefined;
  }
  if (template !== null && typeof template === "object") {
    if (input === null || typeof input !== "object" || Array.isArray(input)) return undefined;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(template)) {
      if (!Object.hasOwn(input, key)) continue;
      const value = sanitizeAgainst((input as Record<string, unknown>)[key], (template as Record<string, unknown>)[key]);
      if (value !== undefined) out[key] = value;
    }
    return out;
  }
  if (typeof template === "number") return typeof input === "number" && Number.isFinite(input) ? input : undefined;
  return typeof input === typeof template ? input : undefined;
}

function deepAssign(target: Record<string, unknown>, patch: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined || FORBIDDEN_KEYS.has(key)) continue;
    const current = Object.hasOwn(target, key) ? target[key] : undefined;
    if (
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      current !== null &&
      typeof current === "object" &&
      !Array.isArray(current)
    ) {
      deepAssign(current as Record<string, unknown>, value as Record<string, unknown>);
    } else {
      target[key] = Array.isArray(value) ? structuredClone(value) : value;
    }
  }
}

/** True for an sRGB colour written as "#rrggbb". */
export function isHexColor(value: unknown): value is string {
  return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value);
}

/** Lists every leaf path in a (partial) settings object. Used for "copy/sync selected settings". */
export function leafPaths(obj: unknown, prefix = ""): string[] {
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) return prefix ? [prefix] : [];
  const paths: string[] = [];
  for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
    paths.push(...leafPaths(value, prefix ? `${prefix}.${key}` : key));
  }
  return paths;
}

/** Top-level groups used by "Copy settings / Sync settings" dialogs. */
export const SETTINGS_GROUPS = [
  { id: "profile", label: "Profile", paths: ["profile", "profileAmount"] },
  { id: "whiteBalance", label: "White Balance", paths: ["whiteBalance"] },
  { id: "light", label: "Light", paths: ["light"] },
  { id: "toneCurve", label: "Tone Curve", paths: ["toneCurve"] },
  { id: "color", label: "Color", paths: ["color"] },
  { id: "colorMixer", label: "Color Mixer", paths: ["colorMixer", "pointColors", "blackAndWhite"] },
  { id: "colorGrading", label: "Color Grading", paths: ["colorGrading"] },
  { id: "effects", label: "Effects", paths: ["effects"] },
  { id: "creative", label: "Creative", paths: ["creative"] },
  { id: "detail", label: "Detail", paths: ["detail"] },
  { id: "optics", label: "Optics", paths: ["optics"] },
  { id: "calibration", label: "Calibration", paths: ["calibration"] },
  { id: "geometry", label: "Geometry", paths: ["geometry"] },
  { id: "crop", label: "Crop", paths: ["crop"] },
  { id: "masks", label: "Masks", paths: ["masks"] },
  { id: "background", label: "Background", paths: ["background"] },
  { id: "retouch", label: "Spot removal", paths: ["retouch"] },
] as const;

/**
 * Groups tied to one photo's composition (crop, geometry, mask shapes, spot positions): left out
 * of presets and quick copy unless the user ticks them.
 */
export const PHOTO_SPECIFIC_GROUPS: readonly string[] = ["crop", "geometry", "masks", "retouch"];

export type SettingsGroupId = (typeof SETTINGS_GROUPS)[number]["id"];

/** Copies the chosen groups from `source` onto `target`, leaving everything else untouched. */
export function copyGroups(
  source: DevelopSettings,
  target: DevelopSettings,
  groups: readonly SettingsGroupId[],
): DevelopSettings {
  const out = cloneSettings(target);
  for (const group of SETTINGS_GROUPS) {
    if (!groups.includes(group.id)) continue;
    for (const path of group.paths) {
      setPath(out, path, structuredClone(getPath(source, path)));
    }
  }
  return out;
}
