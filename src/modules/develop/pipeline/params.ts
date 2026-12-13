import {
  applyMat3,
  decode,
  hsvToRgb,
  IDENTITY3,
  invertMat3,
  luma,
  mulMat3,
  SRGB_TO_WORKING,
  whiteBalanceGains,
  type Mat3,
  type Vec3,
} from "../color";
import type { AiPlaneLookup } from "@/modules/ai/segmentTypes";
import type { AiTarget } from "@/modules/ai/targets";
import { resolveEffectiveSettings } from "../profiles";
import { COLOR_BANDS, type DevelopSettings, type GradeWheel } from "../settings";
import { buildToneLut } from "../toneLut";
import type { RetouchSpot } from "../retouch";
import { MAX_POINT_COLORS, pointColorActive, type PointColor } from "../pointColor";
import { BACKGROUND_MODE_IDS } from "./background";
import { hueChroma, hueColor } from "./creative";
import { aiComponentParams, buildMaskParams, type ComponentParams, type MaskRenderParams } from "./maskOps";

/**
 * Converts user-facing DevelopSettings into the numeric parameters the renderers use.
 * Both the CPU reference renderer and the WebGL renderer consume *only* RenderParams,
 * so any slider-to-maths decision lives here, in one place.
 */

export interface RenderContext {
  /** True for RAW sources (scene-linear data that needs a base tone rendering). */
  isRaw: boolean;
  /** Dimensions of the rendered source image (may be a downscaled preview). */
  srcWidth: number;
  srcHeight: number;
  /** Dimensions of the full-resolution original; pixel radii are defined at this size. */
  fullWidth: number;
  fullHeight: number;
  /** Gains measured from the image for Auto white balance (linear working space). */
  autoWhiteBalance?: Vec3;
  /** Lateral chromatic aberration measured from the image (radial scale offsets). */
  autoCa?: { red: number; blue: number };
  /** Exposure offset in EV recommended by the RAW file (DNG BaselineExposure etc.). */
  baselineExposure?: number;
  /** Develop preview only: the mask drawn as a coloured overlay. */
  overlayMaskId?: string;
  /** AI mask planes computed for this photo so far (see modules/ai/aiMasks.ts). */
  ai?: AiPlaneLookup;
}

export interface GradeParams {
  /** Additive colour offset (chroma only, luma ≈ 0). */
  tint: Vec3;
  /** Additive luminance offset. */
  lum: number;
}

export interface RenderParams {
  // Output
  outWidth: number;
  outHeight: number;
  /** Ratio between rendered source pixels and full-resolution pixels (≤ 1). */
  scale: number;

  // Geometry & optics (see geometry.ts)
  cropCenter: [number, number];
  cropSize: [number, number];
  cropAngle: number;
  /** Inverse homography: transformed → lens-corrected normalised coordinates. */
  inverseHomography: Mat3;
  distortionK: number;
  caScaleRed: number;
  caScaleBlue: number;
  lensVignette: number;

  // Linear stage
  linearMatrix: Mat3;

  // Noise reduction (encoded space)
  nrLuma: number;
  nrLumaSigma: number;
  nrColor: number;
  nrColorSigma: number;
  /** Spatial reach of the chroma filter relative to the radius (colour smoothness). */
  nrColorSpread: number;
  nrRadius: number;

  // Dehaze
  dehaze: number;

  // Tone
  toneLut: Float32Array;

  // Local contrast
  clarity: number;
  texture: number;
  claritySigma: number;
  textureSigma: number;

  // Colour
  saturation: number;
  vibrance: number;
  /** 8 hue shifts (degrees), 8 saturation factors, 8 luminance factors. */
  hslHue: Float32Array;
  hslSat: Float32Array;
  hslLum: Float32Array;
  hslActive: boolean;
  /** Point Color swatches that change something (at most MAX_POINT_COLORS), in order. */
  pointColors: PointColor[];
  bwEnabled: boolean;
  bwMix: Float32Array;
  gradeShadows: GradeParams;
  gradeMidtones: GradeParams;
  gradeHighlights: GradeParams;
  gradeGlobal: GradeParams;
  gradePivot: number;
  gradeWidth: number;
  gradeActive: boolean;
  shadowTint: number;

  // Detail
  sharpenAmount: number;
  sharpenSigma: number;
  sharpenDetail: number;
  sharpenMasking: number;

  // Effects
  vignetteAmount: number;
  vignetteMidpoint: number;
  vignetteRoundness: number;
  vignetteFeather: number;
  vignetteHighlights: number;
  grainAmount: number;
  grainSize: number;
  grainRoughness: number;

  // Creative looks, see creative.ts (amounts 0..1, sigmas in output pixels)
  glowAmount: number;
  /** Linear luma where highlights start to glow. */
  glowThreshold: number;
  glowSigma: number;
  halationAmount: number;
  halationSigma: number;
  softAmount: number;
  softSigma: number;
  leakAmount: number;
  /** Linear working-space colour of the leaking light. */
  leakColor: Vec3;
  /** Unit vector (image axes, y down) pointing to the edge the light comes from. */
  leakDir: [number, number];
  flareAmount: number;
  /** Flare centre as a fraction of the output frame. */
  flareCenter: [number, number];
  duoAmount: number;
  /** Encoded chroma of the shadow and highlight hues. */
  duoShadow: Vec3;
  duoHighlight: Vec3;
  /** Tilt-shift: the strongest blur (output pixels; 0: off), see tiltWeight in creative.ts. */
  tiltSigma: number;
  /** A point on the sharp band's centre line, as a fraction of the output frame. */
  tiltCenter: [number, number];
  /** Unit normal of the band (image axes, y down). */
  tiltNormal: [number, number];
  /** Half the band's thickness, as a fraction of the output's long side. */
  tiltHalf: number;

  // Masks (local adjustments), see maskOps.ts
  masks: MaskRenderParams[];
  /**
   * AI targets that visible masks need but ctx.ai does not have yet; those masks are left out
   * of `masks`. Empty when the frame is complete.
   */
  aiPending: AiTarget[];
  /** Source width and height divided by its long side (mask distances use this space). */
  maskAspect: [number, number];

  // Background replacement, see background.ts
  /** BACKGROUND_MODE_IDS; 0 (keep) also while the subject's AI plane is not computed yet. */
  bgMode: number;
  /** The subject's AI selection (null when bgMode is 0). */
  bgSubject: ComponentParams | null;
  /** Replacement colour, linear working space. */
  bgColor: Vec3;
  /** Reach (output pixels) of the old-background estimate taken out of soft edges. */
  bgEdgeSigma: number;
  /** Blur (output pixels) of the background in "blur" mode. */
  bgBlurSigma: number;

  /** Retouch spots, applied to the source before every other stage (see retouchOps.ts). */
  retouch: RetouchSpot[];
}

/** "#rrggbb" (sRGB) → linear working-space colour; black for anything else. */
export function hexToWorking(hex: string): Vec3 {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return [0, 0, 0];
  return applyMat3(SRGB_TO_WORKING, [decode(parseInt(m[1], 16) / 255), decode(parseInt(m[2], 16) / 255), decode(parseInt(m[3], 16) / 255)]);
}

/** Hue centres of the eight colour bands, in degrees. */
export const BAND_HUES = [0, 30, 60, 120, 180, 240, 270, 300];
/** Maximum hue shift of a band at ±100. */
export const BAND_HUE_REACH = 30;

/**
 * Computes the crop rectangle in source pixels. The crop is stored normalised (0..1) in the
 * transformed image; when an aspect ratio is locked, `crop` values are already constrained
 * by the crop tool, so this only converts units.
 */
function cropGeometry(settings: DevelopSettings, ctx: RenderContext) {
  const c = settings.crop;
  const left = Math.min(c.left, c.right - 0.01);
  const top = Math.min(c.top, c.bottom - 0.01);
  const w = Math.max(0.01, c.right - left);
  const h = Math.max(0.01, c.bottom - top);
  return {
    center: [(left + w / 2) * ctx.srcWidth, (top + h / 2) * ctx.srcHeight] as [number, number],
    size: [w * ctx.srcWidth, h * ctx.srcHeight] as [number, number],
  };
}

/** Homography for Geometry (keystone, rotate, scale, aspect, offset) in normalised coordinates. */
export function geometryHomography(g: DevelopSettings["geometry"]): Mat3 {
  const perspective: Mat3 = [1, 0, 0, 0, 1, 0, (g.horizontal / 100) * 0.35, (g.vertical / 100) * 0.35, 1];
  const a = (g.rotate * Math.PI) / 180;
  const rotation: Mat3 = [Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a), 0, 0, 0, 1];
  const s = g.scale / 100;
  const aspect = 1 + (g.aspect / 100) * 0.5;
  const scale: Mat3 = [s * Math.sqrt(aspect), 0, 0, 0, s / Math.sqrt(aspect), 0, 0, 0, 1];
  const offset: Mat3 = [1, 0, (g.offsetX / 100) * 0.5, 0, 1, (g.offsetY / 100) * 0.5, 0, 0, 1];
  return mulMat3(offset, mulMat3(scale, mulMat3(rotation, perspective)));
}

function invertHomography(h: Mat3): Mat3 {
  try {
    return invertMat3(h);
  } catch {
    return [...IDENTITY3] as Mat3;
  }
}

/** Rotates a colour's chroma around the grey axis and scales it, preserving its luma. */
function shiftPrimary(column: Vec3, hueDegrees: number, satFactor: number): Vec3 {
  const y = luma(column[0], column[1], column[2]);
  const c: Vec3 = [column[0] - y, column[1] - y, column[2] - y];
  const t = (hueDegrees * Math.PI) / 180;
  const k = 1 / Math.sqrt(3);
  const cos = Math.cos(t);
  const sin = Math.sin(t);
  // Rodrigues rotation around the unit grey axis (k, k, k).
  const dot = k * (c[0] + c[1] + c[2]);
  const cross: Vec3 = [k * (c[2] - c[1]), k * (c[0] - c[2]), k * (c[1] - c[0])];
  const rotated: Vec3 = [0, 1, 2].map((i) => c[i] * cos + cross[i] * sin + k * dot * (1 - cos)) as Vec3;
  const out: Vec3 = [rotated[0] * satFactor + y, rotated[1] * satFactor + y, rotated[2] * satFactor + y];
  const y2 = luma(out[0], out[1], out[2]);
  const fix = y - y2;
  return [out[0] + fix, out[1] + fix, out[2] + fix];
}

export function calibrationMatrix(cal: DevelopSettings["calibration"]): Mat3 {
  const columns: Vec3[] = [
    shiftPrimary([1, 0, 0], (cal.redHue / 100) * 20, 1 + (cal.redSaturation / 100) * 0.5),
    shiftPrimary([0, 1, 0], (cal.greenHue / 100) * 20, 1 + (cal.greenSaturation / 100) * 0.5),
    shiftPrimary([0, 0, 1], (cal.blueHue / 100) * 20, 1 + (cal.blueSaturation / 100) * 0.5),
  ];
  return [
    columns[0][0], columns[1][0], columns[2][0],
    columns[0][1], columns[1][1], columns[2][1],
    columns[0][2], columns[1][2], columns[2][2],
  ];
}

function gradeParams(wheel: GradeWheel, strength: number): GradeParams {
  const dir = hsvToRgb(wheel.hue, 1, 1);
  const y = luma(dir[0], dir[1], dir[2]);
  const k = (wheel.saturation / 100) * strength;
  return { tint: [(dir[0] - y) * k, (dir[1] - y) * k, (dir[2] - y) * k], lum: (wheel.luminance / 100) * 0.25 };
}

export function buildRenderParams(settings: DevelopSettings, ctx: RenderContext): RenderParams {
  const { effective: s, baseContrast } = resolveEffectiveSettings(settings, ctx.isRaw);
  const scale = Math.min(1, ctx.srcWidth / Math.max(1, ctx.fullWidth));
  const minFull = Math.min(ctx.fullWidth, ctx.fullHeight);
  const crop = cropGeometry(s, ctx);

  // White balance & exposure folded into one linear matrix (with calibration).
  let gains = whiteBalanceGains(s.whiteBalance.temperature, s.whiteBalance.tint);
  if (s.whiteBalance.mode === "auto" && ctx.autoWhiteBalance) {
    gains = [gains[0] * ctx.autoWhiteBalance[0], gains[1] * ctx.autoWhiteBalance[1], gains[2] * ctx.autoWhiteBalance[2]];
  }
  const exposure = Math.pow(2, s.light.exposure + (ctx.isRaw ? (ctx.baselineExposure ?? 0) : 0));
  const diag: Mat3 = [gains[0] * exposure, 0, 0, 0, gains[1] * exposure, 0, 0, 0, gains[2] * exposure];
  const linearMatrix = mulMat3(calibrationMatrix(s.calibration), diag);

  const hslHue = new Float32Array(8);
  const hslSat = new Float32Array(8);
  const hslLum = new Float32Array(8);
  const bwMix = new Float32Array(8);
  let hslActive = false;
  COLOR_BANDS.forEach((band, i) => {
    const m = s.colorMixer[band];
    hslHue[i] = (m.hue / 100) * BAND_HUE_REACH;
    hslSat[i] = m.saturation / 100;
    hslLum[i] = m.luminance / 100;
    bwMix[i] = s.blackAndWhite.mix[band] / 100;
    if (m.hue || m.saturation || m.luminance) hslActive = true;
  });

  const g = s.colorGrading;
  const gradeActive = [g.shadows, g.midtones, g.highlights, g.global].some((w) => w.saturation > 0 || w.luminance !== 0);

  // Optics: auto CA measured from the image, scaled by the CA amount, plus manual fringe sliders.
  const caAmount = s.optics.chromaticAberration / 100;
  const caScaleRed = 1 + (ctx.autoCa?.red ?? 0) * caAmount + (s.optics.caRedCyan / 100) * 0.002;
  const caScaleBlue = 1 + (ctx.autoCa?.blue ?? 0) * caAmount + (s.optics.caBlueYellow / 100) * 0.002;

  const longSide = Math.max(ctx.fullWidth, ctx.fullHeight, 1);
  const maskAspect: [number, number] = [ctx.fullWidth / longSide, ctx.fullHeight / longSide];
  const maskParams = buildMaskParams(s.masks, maskAspect, ctx.overlayMaskId, ctx.ai);

  const nr = s.detail.noiseReduction;
  const sh = s.detail.sharpening;
  const fx = s.effects;
  const cr = s.creative;

  // Background replacement waits for its AI plane like a mask does (then it is listed as pending).
  const aiPending = new Set(maskParams.aiPending);
  const bg = s.background;
  const bgPlane = bg.mode === "keep" ? null : ctx.ai?.(bg.subject);
  if (bg.mode !== "keep" && !bgPlane) aiPending.add(bg.subject);

  return {
    outWidth: Math.max(1, Math.round(crop.size[0])),
    outHeight: Math.max(1, Math.round(crop.size[1])),
    scale,
    cropCenter: crop.center,
    cropSize: crop.size,
    cropAngle: (s.crop.angle * Math.PI) / 180,
    inverseHomography: invertHomography(geometryHomography(s.geometry)),
    distortionK: -(s.optics.distortion / 100) * 0.25,
    caScaleRed,
    caScaleBlue,
    lensVignette: s.optics.vignetting / 100,

    linearMatrix,

    nrLuma: nr.luminance / 100,
    nrLumaSigma: 0.01 + (nr.luminance / 100) * 0.1 * (1.2 - nr.luminanceDetail / 100) * (1 - nr.luminanceContrast / 250),
    nrColor: nr.color / 100,
    nrColorSigma: 0.02 + (nr.color / 100) * 0.25 * (1.2 - nr.colorDetail / 100),
    nrColorSpread: 0.3 + (nr.colorSmoothness / 100) * 0.6,
    nrRadius: Math.max(1, Math.min(4, Math.round((1 + (Math.max(nr.luminance, nr.color) / 100) * 3) * Math.max(scale, 0.5)))),

    dehaze: fx.dehaze / 100,

    toneLut: buildToneLut({ light: s.light, toneCurve: s.toneCurve }, baseContrast),

    clarity: fx.clarity / 100,
    texture: fx.texture / 100,
    claritySigma: Math.max(1, minFull * scale * 0.012),
    textureSigma: Math.max(1, minFull * scale * 0.0025),

    saturation: s.color.saturation / 100,
    vibrance: s.color.vibrance / 100,
    hslHue,
    hslSat,
    hslLum,
    hslActive,
    pointColors: s.pointColors.filter(pointColorActive).slice(0, MAX_POINT_COLORS),
    bwEnabled: s.blackAndWhite.enabled,
    bwMix,
    gradeShadows: gradeParams(g.shadows, 0.3),
    gradeMidtones: gradeParams(g.midtones, 0.25),
    gradeHighlights: gradeParams(g.highlights, 0.3),
    gradeGlobal: gradeParams(g.global, 0.2),
    gradePivot: 0.5 - (g.balance / 100) * 0.3,
    gradeWidth: 0.12 + (g.blending / 100) * 0.38,
    gradeActive,
    shadowTint: s.calibration.shadowTint / 100,

    sharpenAmount: (sh.amount / 100) * 1.2,
    sharpenSigma: Math.max(0.3, sh.radius * scale),
    sharpenDetail: sh.detail / 100,
    sharpenMasking: sh.masking / 100,

    vignetteAmount: fx.vignette.amount / 100,
    vignetteMidpoint: fx.vignette.midpoint / 100,
    vignetteRoundness: fx.vignette.roundness / 100,
    vignetteFeather: fx.vignette.feather / 100,
    vignetteHighlights: fx.vignette.highlights / 100,
    grainAmount: fx.grain.amount / 100,
    grainSize: Math.max(1, (1 + (fx.grain.size / 100) * 4) * Math.max(scale, 0.25)),
    grainRoughness: fx.grain.roughness / 100,

    glowAmount: cr.glow.amount / 100,
    glowThreshold: decode(0.35 + (cr.glow.threshold / 100) * 0.6),
    glowSigma: Math.max(1, longSide * scale * (0.004 + (cr.glow.size / 100) * 0.04)),
    halationAmount: cr.halation.amount / 100,
    halationSigma: Math.max(1, longSide * scale * (0.002 + (cr.halation.size / 100) * 0.02)),
    softAmount: cr.softFocus.amount / 100,
    softSigma: Math.max(1, longSide * scale * (0.002 + (cr.softFocus.size / 100) * 0.025)),
    leakAmount: cr.lightLeak.amount / 100,
    leakColor: hueColor(cr.lightLeak.hue, 0.85),
    leakDir: [Math.cos((cr.lightLeak.angle * Math.PI) / 180), -Math.sin((cr.lightLeak.angle * Math.PI) / 180)],
    flareAmount: cr.flare.amount / 100,
    flareCenter: [cr.flare.x / 100, cr.flare.y / 100],
    duoAmount: cr.duotone.amount / 100,
    duoShadow: hueChroma(cr.duotone.shadowHue),
    duoHighlight: hueChroma(cr.duotone.highlightHue),
    tiltSigma: cr.tiltShift.amount > 0 ? Math.max(1, longSide * scale * (cr.tiltShift.amount / 100) * 0.015) : 0,
    tiltCenter: [0.5, cr.tiltShift.position / 100],
    tiltNormal: [Math.sin((cr.tiltShift.angle * Math.PI) / 180), Math.cos((cr.tiltShift.angle * Math.PI) / 180)],
    tiltHalf: (cr.tiltShift.width / 100) * 0.3,

    masks: maskParams.masks,
    aiPending: [...aiPending],
    maskAspect,
    bgMode: bgPlane ? BACKGROUND_MODE_IDS[bg.mode] : 0,
    bgSubject: bgPlane ? aiComponentParams(bgPlane) : null,
    bgColor: hexToWorking(bg.color),
    // About the width of the soft edges of AI selections (see ai/refine.ts).
    bgEdgeSigma: Math.max(1, longSide * scale * 0.02),
    bgBlurSigma: Math.max(1, longSide * scale * (0.002 + (bg.blur / 100) * 0.03)),
    retouch: s.retouch,
  };
}
