import { createId } from "@/lib/id";
import { sanitizeSettingsPatch } from "@/modules/develop/settings";
import { convertLightroomSettings, nativeReport } from "./convert";
import { PRESET_CATEGORIES, type AdaptiveFlags, type LrSettings, type Preset } from "./types";

/**
 * This application's own preset file format (`.pepreset`): versioned JSON.
 * Exported presets keep their Lightroom source data so a round trip loses nothing.
 */

export const PEP_PRESET_FORMAT = "pep-preset";
export const PEP_PRESET_VERSION = 1;

interface PepPresetFile {
  format: typeof PEP_PRESET_FORMAT;
  version: number;
  preset: Omit<Preset, "id" | "favorite" | "createdAt" | "updatedAt">;
}

export function serializePepPreset(preset: Preset): string {
  const { id: _id, favorite: _favorite, createdAt: _created, updatedAt: _updated, ...rest } = preset;
  void _id;
  void _favorite;
  void _created;
  void _updated;
  const file: PepPresetFile = { format: PEP_PRESET_FORMAT, version: PEP_PRESET_VERSION, preset: rest };
  return JSON.stringify(file, null, 2);
}

export function parsePepPreset(text: string): Preset {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("The preset file is not valid JSON.");
  }
  const file = data as Partial<PepPresetFile>;
  if (file?.format !== PEP_PRESET_FORMAT) throw new Error("Not a .pepreset file.");
  if (typeof file.version !== "number" || file.version > PEP_PRESET_VERSION) {
    throw new Error(`Unsupported .pepreset version ${String(file.version)}.`);
  }
  const p = file.preset;
  if (!p || typeof p.name !== "string" || typeof p.settings !== "object" || p.settings === null) {
    throw new Error("The .pepreset file is missing its name or settings.");
  }
  // Everything below is rebuilt from validated fields; nothing from the file is spread in.
  const now = Date.now();
  const source = sanitizeSource(p.source);
  return {
    id: createId(),
    name: p.name.slice(0, 200),
    group: typeof p.group === "string" ? p.group.slice(0, 200) : "Imported",
    category: isCategory(p.category) ? p.category : "User",
    supportsAmount: typeof p.supportsAmount === "boolean" ? p.supportsAmount : true,
    settings: sanitizeSettingsPatch(p.settings),
    adaptive: sanitizeAdaptive(p.adaptive),
    source,
    // A preset converted from Lightroom gets its report recomputed from the kept source data,
    // so a file cannot claim better compatibility than it has.
    compatibility: source?.lightroomSettings ? convertLightroomSettings(source.lightroomSettings).report : nativeReport(),
    favorite: false,
    createdAt: now,
    updatedAt: now,
  };
}

function isCategory(value: unknown): value is Preset["category"] {
  return value === "Imported" || value === "User" || (PRESET_CATEGORIES as readonly unknown[]).includes(value);
}

function sanitizeAdaptive(value: unknown): AdaptiveFlags {
  if (!value || typeof value !== "object") return {};
  const v = value as Record<string, unknown>;
  const out: AdaptiveFlags = {};
  if (v.autoTone === true) out.autoTone = true;
  if (v.autoWhiteBalance === true) out.autoWhiteBalance = true;
  return out;
}

function sanitizeSource(value: unknown): Preset["source"] {
  if (!value || typeof value !== "object") return undefined;
  const v = value as Record<string, unknown>;
  const formats = ["xmp", "dng", "lrtemplate", "pep"];
  if (typeof v.format !== "string" || !formats.includes(v.format)) return undefined;
  const settings = v.lightroomSettings;
  const lightroomSettings =
    settings && typeof settings === "object" && !Array.isArray(settings)
      ? (Object.assign(Object.create(null), settings) as LrSettings)
      : undefined;
  return {
    format: v.format as NonNullable<Preset["source"]>["format"],
    fileName: typeof v.fileName === "string" ? v.fileName : "preset",
    lightroomSettings,
    uuid: typeof v.uuid === "string" ? v.uuid : undefined,
  };
}
