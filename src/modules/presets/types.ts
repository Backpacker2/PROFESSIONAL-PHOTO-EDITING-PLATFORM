import type { DeepPartial, DevelopSettings } from "@/modules/develop/settings";

/**
 * A value as stored in a Lightroom preset, after reading it from XMP, LRTemplate or DNG.
 * Scalars stay strings/numbers/booleans exactly as read; sequences (curves) become arrays;
 * nested structures (Look, masks) become records.
 */
export type LrValue = string | number | boolean | LrValue[] | { [key: string]: LrValue };

/** All `crs:` settings of one preset, keyed without namespace prefix (e.g. "Exposure2012"). */
export type LrSettings = Record<string, LrValue>;

/** Preset as read from a Lightroom file, before conversion. */
export interface LightroomPresetData {
  name: string;
  group?: string;
  uuid?: string;
  /** Lightroom "SupportsAmount": the preset can be applied with an amount slider. */
  supportsAmount: boolean;
  settings: LrSettings;
}

export type PresetFormat = "xmp" | "dng" | "lrtemplate" | "pep";

/**
 * How well one Lightroom setting maps onto this application.
 * - full: mapped to the equivalent control in this app. The rendering uses this app's own
 *   image maths, so the look is close to Lightroom's but not pixel-identical.
 * - partial: applied, but the result can differ (explained in `note`).
 * - unsupported: kept in the preset, not applied.
 * - requiresProfile: needs a camera-matching colour profile.
 * - requiresProfileFile: needs an extra profile/LUT/lens-profile file.
 * - requiresLightroomFeature: depends on a Lightroom-only feature.
 * - metadata: descriptive data, not an edit setting.
 */
export type SupportLevel =
  | "full"
  | "partial"
  | "unsupported"
  | "requiresProfile"
  | "requiresProfileFile"
  | "requiresLightroomFeature"
  | "metadata";

export interface SettingReport {
  /** Lightroom setting name, e.g. "Exposure2012". */
  key: string;
  /** Original value, as text, for display. */
  value: string;
  level: SupportLevel;
  /** Internal settings paths this setting was mapped to. */
  mappedTo: string[];
  note?: string;
}

export type OverallSupport = "full" | "partial" | "unsupported";

export interface CompatibilityReport {
  overall: OverallSupport;
  entries: SettingReport[];
  counts: Record<SupportLevel, number>;
}

/** Behaviour that must be evaluated per photo when the preset is applied (adaptive settings). */
export interface AdaptiveFlags {
  autoTone?: boolean;
  autoWhiteBalance?: boolean;
}

/** A preset in this application's library. */
export interface Preset {
  id: string;
  name: string;
  /** Folder/group in the preset library. */
  group: string;
  category: PresetCategory | "Imported" | "User";
  favorite: boolean;
  createdAt: number;
  updatedAt: number;
  supportsAmount: boolean;
  /** The values applied to a photo. Only the keys the preset defines are present. */
  settings: DeepPartial<DevelopSettings>;
  adaptive: AdaptiveFlags;
  /** Present for imported presets: the source data, kept verbatim. */
  source?: {
    format: PresetFormat;
    fileName: string;
    /** Every Lightroom setting exactly as read. Never pruned. */
    lightroomSettings?: LrSettings;
    /** Id of the stored original file blob (never modified). */
    originalFileId?: string;
    uuid?: string;
  };
  compatibility?: CompatibilityReport;
}

export const PRESET_CATEGORIES = [
  "Portrait",
  "Wedding",
  "Cinematic",
  "Moody",
  "Film",
  "Vintage",
  "Landscape",
  "Travel",
  "Fashion",
  "Street",
  "Product",
  "Architecture",
  "Black & White",
  "Nature",
  "Commercial",
] as const;

export type PresetCategory = (typeof PRESET_CATEGORIES)[number];
