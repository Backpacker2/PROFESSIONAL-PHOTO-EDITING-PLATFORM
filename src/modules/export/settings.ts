import type { MetadataMode } from "./metadata";
import type { OutputSpace } from "./icc";
import type { OutputSharpening } from "./output";
import type { ResizeOptions } from "./resize";

/** File formats Export Studio writes. "original" copies the imported file unchanged. */
export type ExportFormat = "jpeg" | "webp" | "png" | "tiff" | "original";

/** `alpha`: the format keeps transparency (a removed background). */
export const EXPORT_FORMATS: Record<ExportFormat, { label: string; extension: string; mimeType: string; bitDepths: (8 | 16)[]; lossy: boolean; alpha: boolean }> = {
  jpeg: { label: "JPEG", extension: "jpg", mimeType: "image/jpeg", bitDepths: [8], lossy: true, alpha: false },
  webp: { label: "WebP", extension: "webp", mimeType: "image/webp", bitDepths: [8], lossy: true, alpha: true },
  png: { label: "PNG", extension: "png", mimeType: "image/png", bitDepths: [8, 16], lossy: false, alpha: true },
  tiff: { label: "TIFF", extension: "tif", mimeType: "image/tiff", bitDepths: [8, 16], lossy: false, alpha: true },
  original: { label: "Original file", extension: "", mimeType: "", bitDepths: [], lossy: false, alpha: false },
};

export type WatermarkPosition = "topLeft" | "topRight" | "bottomLeft" | "bottomRight" | "center";

export interface WatermarkSettings {
  enabled: boolean;
  text: string;
  /** Text height as a percentage of the image's short edge. */
  size: number;
  /** 0..100 */
  opacity: number;
  position: WatermarkPosition;
  color: "white" | "black";
}

export interface ExportSettings {
  format: ExportFormat;
  /** JPEG/WebP quality, 1..100. */
  quality: number;
  /** PNG/TIFF only; JPEG and WebP are always 8-bit. */
  bitDepth: 8 | 16;
  colorSpace: OutputSpace;
  resize: ResizeOptions;
  sharpening: OutputSharpening;
  metadata: MetadataMode;
  watermark: WatermarkSettings;
  /** File name template without extension (see src/lib/naming.ts). */
  fileName: string;
}

export interface ExportPreset {
  id: string;
  name: string;
  builtIn?: boolean;
  settings: ExportSettings;
}

export const DEFAULT_EXPORT_SETTINGS: ExportSettings = {
  format: "jpeg",
  quality: 90,
  bitDepth: 8,
  colorSpace: "srgb",
  resize: { mode: "none", value: 2048, dontEnlarge: true },
  sharpening: "off",
  metadata: "all",
  watermark: { enabled: false, text: "© ", size: 4, opacity: 70, position: "bottomRight", color: "white" },
  fileName: "{name}",
};

function preset(id: string, name: string, changes: Partial<ExportSettings>): ExportPreset {
  return { id, name, builtIn: true, settings: { ...structuredClone(DEFAULT_EXPORT_SETTINGS), ...changes } };
}

export const BUILT_IN_EXPORT_PRESETS: ExportPreset[] = [
  preset("builtin:full-jpeg", "Full size JPEG (sRGB)", {}),
  preset("builtin:web", "Web 2048 px (sRGB)", {
    quality: 82,
    resize: { mode: "longEdge", value: 2048, dontEnlarge: true },
    sharpening: "standard",
    metadata: "copyright",
    fileName: "{name}-web",
  }),
  preset("builtin:social", "Social, short edge 1080 px (sRGB)", {
    quality: 85,
    resize: { mode: "shortEdge", value: 1080, dontEnlarge: true },
    sharpening: "standard",
    metadata: "noLocation",
  }),
  preset("builtin:print", "Print TIFF 16-bit (Adobe RGB)", { format: "tiff", bitDepth: 16, colorSpace: "adobeRgb" }),
  preset("builtin:p3-png", "Wide gamut PNG 16-bit (Display P3)", { format: "png", bitDepth: 16, colorSpace: "displayP3" }),
  preset("builtin:original", "Original files", { format: "original", metadata: "all" }),
];

/** Bit depth actually written for these settings. */
export function effectiveBitDepth(s: ExportSettings): 8 | 16 {
  const depths = EXPORT_FORMATS[s.format].bitDepths;
  return depths.includes(s.bitDepth) ? s.bitDepth : 8;
}

/**
 * Brings stored settings (possibly from an older version or edited by hand) back into the
 * valid ranges, filling missing fields from the defaults.
 */
export function normalizeExportSettings(input: Partial<ExportSettings> | undefined): ExportSettings {
  const d = DEFAULT_EXPORT_SETTINGS;
  const s = { ...structuredClone(d), ...(input ?? {}) } as ExportSettings;
  const clamp = (v: unknown, min: number, max: number, fallback: number) =>
    typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
  return {
    format: Object.hasOwn(EXPORT_FORMATS, s.format) ? s.format : d.format,
    quality: Math.round(clamp(s.quality, 1, 100, d.quality)),
    bitDepth: s.bitDepth === 16 ? 16 : 8,
    colorSpace: ["srgb", "displayP3", "adobeRgb"].includes(s.colorSpace) ? s.colorSpace : d.colorSpace,
    resize: {
      mode: ["none", "longEdge", "shortEdge", "width", "height", "megapixels"].includes(s.resize?.mode) ? s.resize.mode : "none",
      value: clamp(s.resize?.value, 0.01, 65_000, d.resize.value),
      dontEnlarge: s.resize?.dontEnlarge !== false,
    },
    sharpening: ["off", "low", "standard", "high"].includes(s.sharpening) ? s.sharpening : d.sharpening,
    metadata: ["all", "noLocation", "copyright", "none"].includes(s.metadata) ? s.metadata : d.metadata,
    watermark: {
      enabled: s.watermark?.enabled === true,
      text: typeof s.watermark?.text === "string" ? s.watermark.text : d.watermark.text,
      size: clamp(s.watermark?.size, 1, 25, d.watermark.size),
      opacity: clamp(s.watermark?.opacity, 0, 100, d.watermark.opacity),
      position: ["topLeft", "topRight", "bottomLeft", "bottomRight", "center"].includes(s.watermark?.position)
        ? s.watermark.position
        : d.watermark.position,
      color: s.watermark?.color === "black" ? "black" : "white",
    },
    fileName: typeof s.fileName === "string" && s.fileName.trim() ? s.fileName : d.fileName,
  };
}
