import { createId } from "@/lib/id";
import type { Preset } from "./types";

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
  const now = Date.now();
  return {
    ...p,
    id: createId(),
    group: typeof p.group === "string" ? p.group : "Imported",
    category: p.category ?? "User",
    supportsAmount: p.supportsAmount ?? true,
    adaptive: p.adaptive ?? {},
    favorite: false,
    createdAt: now,
    updatedAt: now,
  };
}
