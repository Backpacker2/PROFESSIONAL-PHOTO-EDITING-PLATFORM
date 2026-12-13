import {
  COLOR_BANDS,
  type ColorBand,
  type DeepPartial,
  type DevelopSettings,
} from "@/modules/develop/settings";
import type {
  AdaptiveFlags,
  CompatibilityReport,
  LrSettings,
  LrValue,
  OverallSupport,
  SettingReport,
  SupportLevel,
} from "./types";
import { describeValue, toBool, toCurve, toNumber } from "./values";

/**
 * Conversion layer: Lightroom (Camera Raw) settings → this application's DevelopSettings.
 *
 * Every key of the input appears exactly once in the report, so nothing is dropped silently.
 * Keys are processed by, in order: descriptive metadata, direct numeric mappings,
 * special handlers (curves, white balance, profile, crop…), known-but-unsupported keys,
 * and finally "unknown" for anything else.
 */

export interface ConversionResult {
  settings: DeepPartial<DevelopSettings>;
  adaptive: AdaptiveFlags;
  report: CompatibilityReport;
}

/** Lightroom band names as used in key suffixes (HueAdjustmentRed, GrayMixerAqua…). */
const LR_BANDS: Record<ColorBand, string> = {
  red: "Red",
  orange: "Orange",
  yellow: "Yellow",
  green: "Green",
  aqua: "Aqua",
  blue: "Blue",
  purple: "Purple",
  magenta: "Magenta",
};

interface DirectMapping {
  path: string;
  /** Optional value transform (Lightroom → internal). */
  transform?: (value: number) => number;
  level?: SupportLevel;
  note?: string;
}

/** Settings that map 1:1 (same meaning, same range). */
const DIRECT: Record<string, DirectMapping> = {
  Exposure2012: { path: "light.exposure" },
  Contrast2012: { path: "light.contrast" },
  Highlights2012: { path: "light.highlights" },
  Shadows2012: { path: "light.shadows" },
  Whites2012: { path: "light.whites" },
  Blacks2012: { path: "light.blacks" },
  Texture: { path: "effects.texture" },
  Clarity2012: { path: "effects.clarity" },
  Dehaze: { path: "effects.dehaze" },
  Vibrance: { path: "color.vibrance" },
  Saturation: { path: "color.saturation" },
  IncrementalTemperature: { path: "whiteBalance.temperature" },
  IncrementalTint: { path: "whiteBalance.tint" },
  ParametricShadows: { path: "toneCurve.shadows" },
  ParametricDarks: { path: "toneCurve.darks" },
  ParametricLights: { path: "toneCurve.lights" },
  ParametricHighlights: { path: "toneCurve.highlights" },
  ParametricShadowSplit: { path: "toneCurve.shadowSplit" },
  ParametricMidtoneSplit: { path: "toneCurve.midtoneSplit" },
  ParametricHighlightSplit: { path: "toneCurve.highlightSplit" },
  SplitToningShadowHue: { path: "colorGrading.shadows.hue" },
  SplitToningShadowSaturation: { path: "colorGrading.shadows.saturation" },
  SplitToningHighlightHue: { path: "colorGrading.highlights.hue" },
  SplitToningHighlightSaturation: { path: "colorGrading.highlights.saturation" },
  SplitToningBalance: { path: "colorGrading.balance" },
  ColorGradeMidtoneHue: { path: "colorGrading.midtones.hue" },
  ColorGradeMidtoneSat: { path: "colorGrading.midtones.saturation" },
  ColorGradeMidtoneLum: { path: "colorGrading.midtones.luminance" },
  ColorGradeShadowLum: { path: "colorGrading.shadows.luminance" },
  ColorGradeHighlightLum: { path: "colorGrading.highlights.luminance" },
  ColorGradeGlobalHue: { path: "colorGrading.global.hue" },
  ColorGradeGlobalSat: { path: "colorGrading.global.saturation" },
  ColorGradeGlobalLum: { path: "colorGrading.global.luminance" },
  ColorGradeBlending: { path: "colorGrading.blending" },
  Sharpness: { path: "detail.sharpening.amount" },
  SharpenRadius: { path: "detail.sharpening.radius" },
  SharpenDetail: { path: "detail.sharpening.detail" },
  SharpenEdgeMasking: { path: "detail.sharpening.masking" },
  LuminanceSmoothing: { path: "detail.noiseReduction.luminance" },
  LuminanceNoiseReductionDetail: { path: "detail.noiseReduction.luminanceDetail" },
  LuminanceNoiseReductionContrast: { path: "detail.noiseReduction.luminanceContrast" },
  ColorNoiseReduction: { path: "detail.noiseReduction.color" },
  ColorNoiseReductionDetail: { path: "detail.noiseReduction.colorDetail" },
  ColorNoiseReductionSmoothness: { path: "detail.noiseReduction.colorSmoothness" },
  PostCropVignetteAmount: { path: "effects.vignette.amount" },
  PostCropVignetteMidpoint: { path: "effects.vignette.midpoint" },
  PostCropVignetteRoundness: { path: "effects.vignette.roundness" },
  PostCropVignetteFeather: { path: "effects.vignette.feather" },
  PostCropVignetteHighlightContrast: { path: "effects.vignette.highlights" },
  GrainAmount: { path: "effects.grain.amount" },
  GrainSize: { path: "effects.grain.size" },
  GrainFrequency: { path: "effects.grain.roughness" },
  LensManualDistortionAmount: { path: "optics.distortion" },
  VignetteAmount: { path: "optics.vignetting" },
  PerspectiveVertical: { path: "geometry.vertical" },
  PerspectiveHorizontal: { path: "geometry.horizontal" },
  PerspectiveRotate: { path: "geometry.rotate" },
  PerspectiveScale: { path: "geometry.scale" },
  PerspectiveAspect: { path: "geometry.aspect" },
  PerspectiveX: { path: "geometry.offsetX" },
  PerspectiveY: { path: "geometry.offsetY" },
  ShadowTint: { path: "calibration.shadowTint" },
  RedHue: { path: "calibration.redHue" },
  RedSaturation: { path: "calibration.redSaturation" },
  GreenHue: { path: "calibration.greenHue" },
  GreenSaturation: { path: "calibration.greenSaturation" },
  BlueHue: { path: "calibration.blueHue" },
  BlueSaturation: { path: "calibration.blueSaturation" },
};
for (const band of COLOR_BANDS) {
  const lr = LR_BANDS[band];
  DIRECT[`HueAdjustment${lr}`] = { path: `colorMixer.${band}.hue` };
  DIRECT[`SaturationAdjustment${lr}`] = { path: `colorMixer.${band}.saturation` };
  DIRECT[`LuminanceAdjustment${lr}`] = { path: `colorMixer.${band}.luminance` };
  DIRECT[`GrayMixer${lr}`] = { path: `blackAndWhite.mix.${band}` };
}

/** Keys that describe a preset or file rather than an edit. */
const METADATA_KEYS = new Set([
  "Name",
  "ShortName",
  "SortName",
  "Group",
  "Description",
  "UUID",
  "Version",
  "ProcessVersion",
  "PresetType",
  "Cluster",
  "SupportsAmount",
  "SupportsAmount2",
  "SupportsColor",
  "SupportsMonochrome",
  "SupportsHighDynamicRange",
  "SupportsNormalDynamicRange",
  "SupportsSceneReferred",
  "SupportsOutputReferred",
  "RequiresRGBTables",
  "CameraModelRestriction",
  "Copyright",
  "ContactInfo",
  "HasSettings",
  "HasCrop",
  "AlreadyApplied",
  "RawFileName",
  "ToneCurveName",
  "ToneCurveName2012",
  "CameraProfileDigest",
  "OverrideLookVignette",
  "CompatibleVersion",
  "Converter",
  "GrainSeed",
  "CropConstrainToWarp",
  "CropConstrainToUnitSquare",
  "UprightVersion",
  "UprightCenterMode",
  "UprightCenterNormX",
  "UprightCenterNormY",
  "UprightFocalMode",
  "UprightFocalLength35mm",
  "UprightPreview",
  "UprightTransformCount",
  "UprightDependentDigest",
  "UprightGuidedDependentDigest",
  "UprightFourSegmentsCount",
  "LensProfileSetup",
  "Look",
]);

/** Keys we recognise but cannot apply yet, with the reason shown to the user. */
const KNOWN_UNSUPPORTED: Record<string, { level: SupportLevel; note: string }> = {
  DefringePurpleAmount: { level: "unsupported", note: "Purple defringe is not available yet." },
  DefringePurpleHueLo: { level: "unsupported", note: "Purple defringe is not available yet." },
  DefringePurpleHueHi: { level: "unsupported", note: "Purple defringe is not available yet." },
  DefringeGreenAmount: { level: "unsupported", note: "Green defringe is not available yet." },
  DefringeGreenHueLo: { level: "unsupported", note: "Green defringe is not available yet." },
  DefringeGreenHueHi: { level: "unsupported", note: "Green defringe is not available yet." },
  VignetteMidpoint: {
    level: "partial",
    note: "Lens vignetting midpoint is not modelled; the default midpoint is used.",
  },
  LensProfileName: { level: "requiresProfileFile", note: "Needs the named lens profile (.lcp)." },
  LensProfileFilename: { level: "requiresProfileFile", note: "Needs the named lens profile (.lcp)." },
  LensProfileDigest: { level: "requiresProfileFile", note: "Needs the named lens profile (.lcp)." },
  LensProfileIsEmbedded: { level: "requiresProfileFile", note: "Needs the lens profile embedded in the source file." },
  LensProfileDistortionScale: { level: "requiresProfileFile", note: "Scales a lens profile that is not bundled." },
  LensProfileVignettingScale: { level: "requiresProfileFile", note: "Scales a lens profile that is not bundled." },
  LensProfileChromaticAberrationScale: {
    level: "requiresProfileFile",
    note: "Scales a lens profile that is not bundled.",
  },
  HDREditMode: { level: "requiresLightroomFeature", note: "Lightroom HDR (high dynamic range output) editing." },
  HDRMaxValue: { level: "requiresLightroomFeature", note: "Lightroom HDR (high dynamic range output) editing." },
  SDRBrightness: { level: "requiresLightroomFeature", note: "Lightroom HDR (high dynamic range output) editing." },
  SDRContrast: { level: "requiresLightroomFeature", note: "Lightroom HDR (high dynamic range output) editing." },
  SDRClarity: { level: "requiresLightroomFeature", note: "Lightroom HDR (high dynamic range output) editing." },
  SDRHighlights: { level: "requiresLightroomFeature", note: "Lightroom HDR (high dynamic range output) editing." },
  SDRShadows: { level: "requiresLightroomFeature", note: "Lightroom HDR (high dynamic range output) editing." },
  SDRWhites: { level: "requiresLightroomFeature", note: "Lightroom HDR (high dynamic range output) editing." },
  SDRBlend: { level: "requiresLightroomFeature", note: "Lightroom HDR (high dynamic range output) editing." },
  RetouchInfo: { level: "unsupported", note: "Spot-removal data is photo-specific and is not applied from presets." },
  RetouchAreas: { level: "unsupported", note: "Spot-removal data is photo-specific and is not applied from presets." },
  RedEyeInfo: { level: "unsupported", note: "Red-eye data is photo-specific and is not applied from presets." },
  PointColors: { level: "unsupported", note: "Point Color exists here, but Lightroom's stored swatch values are not mapped to it; pick the colours again." },
  MaskGroupBasedCorrections: { level: "unsupported", note: "Local adjustment masks are kept but not applied yet." },
  GradientBasedCorrections: { level: "unsupported", note: "Linear gradient masks are kept but not applied yet." },
  CircularGradientBasedCorrections: { level: "unsupported", note: "Radial gradient masks are kept but not applied yet." },
  PaintBasedCorrections: { level: "unsupported", note: "Brush masks are kept but not applied yet." },
  LookTable: { level: "requiresProfileFile", note: "Needs the profile/look lookup table it refers to." },
  RGBTable: { level: "requiresProfileFile", note: "Needs the profile/look lookup table it refers to." },
  RGBTables: { level: "requiresProfileFile", note: "Needs the profile/look lookup table it refers to." },
  ToneMapStrength: { level: "unsupported", note: "Tone-map strength is not available." },
  EnhanceDetail: { level: "requiresLightroomFeature", note: "Lightroom Enhance Details." },
  EnhanceDenoise: { level: "requiresLightroomFeature", note: "Lightroom AI Denoise settings." },
  EnhanceSuperResolution: { level: "requiresLightroomFeature", note: "Lightroom Super Resolution." },
};

/** Built-in profiles that correspond to Adobe's generic profiles. */
const ADOBE_PROFILES: Record<string, string> = {
  "adobe standard": "standard",
  "adobe color": "standard",
  "adobe portrait": "portrait",
  "adobe landscape": "landscape",
  "adobe neutral": "neutral",
  "adobe vivid": "vivid",
  "adobe monochrome": "monochrome",
  "adobe standard b&w": "monochrome",
};

function adobeProfile(lowerCaseName: string): string | undefined {
  return Object.hasOwn(ADOBE_PROFILES, lowerCaseName) ? ADOBE_PROFILES[lowerCaseName] : undefined;
}

/** Camera-matching profiles: closest built-in fallback. */
function cameraProfileFallback(name: string): string {
  const n = name.toLowerCase();
  if (n.includes("portrait")) return "portrait";
  if (n.includes("landscape")) return "landscape";
  if (n.includes("neutral") || n.includes("faithful") || n.includes("flat")) return "neutral";
  if (n.includes("vivid") || n.includes("velvia")) return "vivid";
  if (n.includes("mono") || n.includes("acros")) return "monochrome";
  return "standard";
}

type Report = (key: string, level: SupportLevel, mappedTo: string[], note?: string) => void;

export function convertLightroomSettings(lr: LrSettings): ConversionResult {
  const settings: DeepPartial<DevelopSettings> = {};
  const adaptive: AdaptiveFlags = {};
  const entries: SettingReport[] = [];
  const handled = new Set<string>();

  const report: Report = (key, level, mappedTo, note) => {
    if (handled.has(key) || !Object.hasOwn(lr, key)) return;
    handled.add(key);
    entries.push({ key, value: describeValue(lr[key]), level, mappedTo, note });
  };
  const set = (path: string, value: unknown) => setDeep(settings, path, value);
  const has = (key: string) => Object.hasOwn(lr, key);

  // 1. Direct numeric mappings.
  for (const [key, mapping] of Object.entries(DIRECT)) {
    if (!has(key)) continue;
    const n = toNumber(lr[key]);
    if (n === undefined) {
      report(key, "unsupported", [], "Value is not a number.");
      continue;
    }
    set(mapping.path, mapping.transform ? mapping.transform(n) : n);
    report(key, mapping.level ?? "full", [mapping.path], mapping.note);
  }

  // 2. Point curves.
  const curves: Array<[string, string]> = [
    ["ToneCurvePV2012", "toneCurve.master"],
    ["ToneCurvePV2012Red", "toneCurve.red"],
    ["ToneCurvePV2012Green", "toneCurve.green"],
    ["ToneCurvePV2012Blue", "toneCurve.blue"],
  ];
  for (const [key, path] of curves) {
    if (!has(key)) continue;
    const curve = toCurve(lr[key]);
    if (curve) {
      set(path, curve);
      report(key, "full", [path]);
    } else {
      report(key, "unsupported", [], "Curve could not be read (malformed, or more than 1024 points); kept with the preset.");
    }
  }
  // Process Version 2010 single curve: used only when no PV2012 curve exists.
  if (has("ToneCurve")) {
    const curve = toCurve(lr.ToneCurve);
    if (has("ToneCurvePV2012")) {
      report("ToneCurve", "metadata", [], "Legacy curve superseded by ToneCurvePV2012.");
    } else if (curve) {
      set("toneCurve.master", curve);
      report("ToneCurve", "partial", ["toneCurve.master"], "Legacy (PV2010) curve applied to the master curve.");
    }
  }

  // 3. White balance.
  if (has("WhiteBalance")) {
    const mode = String(lr.WhiteBalance).toLowerCase();
    if (mode === "as shot") {
      set("whiteBalance.mode", "asShot");
      report("WhiteBalance", "full", ["whiteBalance.mode"]);
    } else if (mode === "auto") {
      set("whiteBalance.mode", "auto");
      adaptive.autoWhiteBalance = true;
      report(
        "WhiteBalance",
        "partial",
        ["whiteBalance.mode"],
        "Auto white balance is measured per photo by this app's own algorithm, so the result can differ from Lightroom's.",
      );
    } else {
      set("whiteBalance.mode", "custom");
      report("WhiteBalance", "full", ["whiteBalance.mode"], `Lightroom mode "${String(lr.WhiteBalance)}".`);
    }
  }
  const autoWhiteBalance = adaptive.autoWhiteBalance === true;
  if (autoWhiteBalance) {
    // Lightroom also writes the temperature it measured; Auto recomputes it for each photo.
    if (has("Temperature")) report("Temperature", "metadata", [], "Value measured by Lightroom's Auto; this app measures each photo itself.");
    if (has("Tint")) report("Tint", "metadata", [], "Value measured by Lightroom's Auto; this app measures each photo itself.");
  }
  if (has("Temperature") && !has("IncrementalTemperature") && !autoWhiteBalance) {
    const kelvin = toNumber(lr.Temperature);
    if (kelvin && kelvin > 0) {
      set("whiteBalance.temperature", kelvinToIncremental(kelvin));
      set("whiteBalance.mode", "custom");
      report(
        "Temperature",
        "partial",
        ["whiteBalance.temperature"],
        `Absolute ${kelvin} K is converted relative to a 5500 K reference, because each photo's as-shot temperature differs.`,
      );
    }
  }
  if (has("Tint") && !has("IncrementalTint") && !autoWhiteBalance) {
    const tint = toNumber(lr.Tint);
    if (tint !== undefined) {
      set("whiteBalance.tint", clampRange(tint / 1.5, -100, 100));
      report("Tint", "partial", ["whiteBalance.tint"], "Absolute RAW tint (−150…150) is scaled to the relative tint range.");
    }
  }
  // When the incremental value was used, the absolute one is redundant information.
  if (has("Temperature")) report("Temperature", "metadata", [], "Superseded by IncrementalTemperature.");
  if (has("Tint")) report("Tint", "metadata", [], "Superseded by IncrementalTint.");

  // 4. Black & white.
  if (has("ConvertToGrayscale")) {
    const gray = toBool(lr.ConvertToGrayscale);
    set("blackAndWhite.enabled", gray === true);
    report("ConvertToGrayscale", "full", ["blackAndWhite.enabled"]);
  }

  // 5. Profile.
  if (has("CameraProfile")) {
    const name = String(lr.CameraProfile);
    const key = name.trim().toLowerCase();
    if (key === "embedded") {
      set("profile", "standard");
      report("CameraProfile", "full", ["profile"], "Embedded profile: the file's own colour rendering.");
    } else if (adobeProfile(key)) {
      set("profile", adobeProfile(key));
      report(
        "CameraProfile",
        "partial",
        ["profile"],
        `"${name}" is rendered with this app's equivalent built-in profile; Adobe's own profile data is not included.`,
      );
    } else if (key.startsWith("camera ")) {
      set("profile", cameraProfileFallback(name));
      report(
        "CameraProfile",
        "requiresProfile",
        ["profile"],
        `"${name}" is a camera-matching profile. The closest built-in profile is used until a matching profile is installed.`,
      );
    } else {
      report("CameraProfile", "requiresProfileFile", [], `Needs the profile file for "${name}".`);
    }
  }
  if (has("Look")) {
    // Lightroom stores the Adobe Color/Vivid/Portrait… profiles as CameraProfile="Adobe Standard"
    // plus a Look of that name, so the Look decides which built-in profile is closest.
    const look = lr.Look;
    const lookName = isRecord(look) && typeof look.Name === "string" ? look.Name : "unnamed";
    const builtIn = adobeProfile(lookName.trim().toLowerCase());
    if (builtIn) {
      set("profile", builtIn);
      // Look Amount is 0..2 in Lightroom (1 = 100 %); profileAmount is 0..200.
      const amount = isRecord(look) ? toNumber(look.Amount) : undefined;
      const mapped = ["profile"];
      if (amount !== undefined) {
        set("profileAmount", clampRange(amount * 100, 0, 200));
        mapped.push("profileAmount");
      }
      report(
        "Look",
        "partial",
        mapped,
        `"${lookName}" is rendered with this app's equivalent built-in profile${
          amount !== undefined ? ` at ${Math.round(amount * 100)} %` : ""
        }; Adobe's lookup table is not included.`,
      );
    } else {
      report(
        "Look",
        "requiresProfileFile",
        [],
        `Uses the creative profile "${lookName}", whose lookup table is not included. Its data is kept with the preset.`,
      );
    }
  }

  // 6. Crop (only meaningful when HasCrop is true).
  const hasCrop = toBool(lr.HasCrop) === true;
  const cropKeys: Array<[string, string]> = [
    ["CropLeft", "crop.left"],
    ["CropTop", "crop.top"],
    ["CropRight", "crop.right"],
    ["CropBottom", "crop.bottom"],
    ["CropAngle", "crop.angle"],
  ];
  for (const [key, path] of cropKeys) {
    if (!has(key)) continue;
    const n = toNumber(lr[key]);
    if (hasCrop && n !== undefined) {
      set(path, n);
      report(key, "full", [path]);
    } else {
      report(key, "metadata", [], "Ignored because the preset has no active crop (HasCrop is false).");
    }
  }

  // 7. Lens corrections.
  if (has("LensProfileEnable")) {
    const enabled = toBool(lr.LensProfileEnable) === true;
    set("optics.lensProfile", enabled);
    report(
      "LensProfileEnable",
      enabled ? "requiresProfileFile" : "full",
      ["optics.lensProfile"],
      enabled ? "Profile-based lens correction needs a lens profile for each lens; manual corrections still apply." : undefined,
    );
  }
  if (has("AutoLateralCA")) {
    const auto = toBool(lr.AutoLateralCA) === true;
    set("optics.chromaticAberration", auto ? 100 : 0);
    report(
      "AutoLateralCA",
      auto ? "partial" : "full",
      ["optics.chromaticAberration"],
      auto ? "Chromatic aberration is measured per photo by this app's own algorithm." : undefined,
    );
  }
  if (has("PerspectiveUpright")) {
    const mode = toNumber(lr.PerspectiveUpright) ?? 0;
    report(
      "PerspectiveUpright",
      mode === 0 ? "full" : "requiresLightroomFeature",
      [],
      mode === 0 ? undefined : "Automatic Upright analysis is Lightroom-specific; manual Geometry values are applied.",
    );
  }

  // 8. Vignette style.
  if (has("PostCropVignetteStyle")) {
    const style = toNumber(lr.PostCropVignetteStyle) ?? 1;
    report(
      "PostCropVignetteStyle",
      style === 1 ? "full" : "partial",
      [],
      style === 1 ? "Highlight Priority." : "Rendered as Highlight Priority; Color Priority/Paint Overlay differ slightly.",
    );
  }

  // 9. Process Version 2010 basic sliders (only when PV2012 equivalents are absent).
  convertPv2010(lr, set, report);

  // 10. Auto adjustments (evaluated per photo when the preset is applied).
  for (const key of ["AutoTone", "AutoExposure", "AutoContrast", "AutoBrightness", "AutoShadows"]) {
    if (!has(key)) continue;
    if (toBool(lr[key]) === true) {
      adaptive.autoTone = true;
      report(
        key,
        "partial",
        ["adaptive.autoTone"],
        "Auto tone is measured per photo by this app's own algorithm, so the result can differ from Lightroom's.",
      );
    } else {
      report(key, "full", []);
    }
  }

  // 11. Panel enable flags. "False" means Lightroom shows the panel switched off.
  for (const key of Object.keys(lr)) {
    if (!key.startsWith("Enable")) continue;
    const enabled = toBool(lr[key]);
    report(
      key,
      enabled === false ? "partial" : "metadata",
      [],
      enabled === false ? "Panel-off flag: the panel's values are applied as stored." : undefined,
    );
  }

  // 12. Everything else.
  for (const key of Object.keys(lr)) {
    if (handled.has(key)) continue;
    if (METADATA_KEYS.has(key)) report(key, "metadata", []);
    else if (Object.hasOwn(KNOWN_UNSUPPORTED, key)) report(key, KNOWN_UNSUPPORTED[key].level, [], KNOWN_UNSUPPORTED[key].note);
    else report(key, "unsupported", [], "Unknown setting; kept with the preset but not applied.");
  }

  return { settings, adaptive, report: summarise(entries) };
}

function convertPv2010(lr: LrSettings, set: (path: string, value: unknown) => void, report: Report): void {
  const legacy: Array<{ key: string; modern: string; path: string; map: (v: number) => number; note: string }> = [
    { key: "Exposure", modern: "Exposure2012", path: "light.exposure", map: (v) => v, note: "PV2010 exposure." },
    { key: "Contrast", modern: "Contrast2012", path: "light.contrast", map: (v) => v - 25, note: "PV2010 contrast (default +25)." },
    { key: "HighlightRecovery", modern: "Highlights2012", path: "light.highlights", map: (v) => -v, note: "PV2010 Recovery mapped to negative Highlights." },
    { key: "FillLight", modern: "Shadows2012", path: "light.shadows", map: (v) => v * 0.7, note: "PV2010 Fill Light mapped to Shadows." },
    { key: "Shadows", modern: "Blacks2012", path: "light.blacks", map: (v) => -(v - 5), note: "PV2010 Blacks (default 5) mapped to Blacks." },
    { key: "Clarity", modern: "Clarity2012", path: "effects.clarity", map: (v) => v, note: "PV2010 clarity." },
    { key: "Brightness", modern: "Exposure2012", path: "toneCurve.lights", map: (v) => (v - 50) * 0.5, note: "PV2010 Brightness (default 50) approximated with the Lights curve region." },
  ];
  for (const item of legacy) {
    if (!(item.key in lr)) continue;
    const n = toNumber(lr[item.key]);
    if (item.modern in lr) {
      report(item.key, "metadata", [], `Legacy value superseded by ${item.modern}.`);
    } else if (n !== undefined) {
      set(item.path, clampRange(item.map(n), -100, 100));
      report(item.key, "partial", [item.path], item.note);
    }
  }
}

/** Absolute Kelvin → relative temperature slider (positive = warmer), using a 5500 K reference. */
export function kelvinToIncremental(kelvin: number): number {
  const miredShift = 1e6 / 5500 - 1e6 / kelvin;
  return Math.round(clampRange(miredShift / 1.2, -100, 100));
}

function clampRange(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function isRecord(v: LrValue | undefined): v is { [key: string]: LrValue } {
  return v !== undefined && typeof v === "object" && !Array.isArray(v);
}

/** Sets a dotted path on a partial object, creating intermediate objects. */
function setDeep(target: object, path: string, value: unknown): void {
  const keys = path.split(".");
  let cur = target as Record<string, unknown>;
  for (let i = 0; i < keys.length - 1; i++) {
    if (cur[keys[i]] === undefined || cur[keys[i]] === null || typeof cur[keys[i]] !== "object") cur[keys[i]] = {};
    cur = cur[keys[i]] as Record<string, unknown>;
  }
  cur[keys[keys.length - 1]] = value;
}

const EMPTY_COUNTS: Record<SupportLevel, number> = {
  full: 0,
  partial: 0,
  unsupported: 0,
  requiresProfile: 0,
  requiresProfileFile: 0,
  requiresLightroomFeature: 0,
  metadata: 0,
};

/** Report for presets in this app's own format: everything maps natively. */
export function nativeReport(): CompatibilityReport {
  return { overall: "full", entries: [], counts: { ...EMPTY_COUNTS } };
}

export function summarise(entries: SettingReport[]): CompatibilityReport {
  const counts = { ...EMPTY_COUNTS };
  for (const e of entries) counts[e.level]++;
  const applied = counts.full + counts.partial + counts.requiresProfile;
  const problems =
    counts.partial + counts.unsupported + counts.requiresProfile + counts.requiresProfileFile + counts.requiresLightroomFeature;
  let overall: OverallSupport;
  if (applied === 0) overall = "unsupported";
  else if (problems === 0) overall = "full";
  else overall = "partial";
  return { overall, entries, counts };
}

