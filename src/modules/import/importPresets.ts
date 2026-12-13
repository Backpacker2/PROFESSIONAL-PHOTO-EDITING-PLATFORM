/**
 * Import presets: the import dialog's options saved under a name (as Lightroom's import
 * presets), plus the options of the last import, which the dialog starts from. Stored in the
 * catalog's key/value store; the presets are synced (src/modules/sync/tables.ts), the last
 * options are this device's own.
 */

/** The import dialog's options, as the user typed them. */
export interface ImportSettings {
  /** Folder template, e.g. "{date:YYYY}/{date:YYYY-MM-DD}". */
  folder: string;
  /** File name template; empty keeps the names. */
  rename: string;
  skipDuplicates: boolean;
  /** Album to add the photos to; empty for none. */
  albumId: string;
  /** Develop preset to apply; empty for none. */
  developPresetId: string;
  artist: string;
  copyright: string;
  /** Comma separated, as typed. */
  keywords: string;
}

export interface ImportPreset {
  id: string;
  name: string;
  settings: ImportSettings;
}

export const IMPORT_PRESETS_KEY = "import.presets";
export const LAST_IMPORT_SETTINGS_KEY = "import.lastSettings";

export const DEFAULT_IMPORT_SETTINGS: ImportSettings = {
  folder: "{date:YYYY}/{date:YYYY-MM-DD}",
  rename: "",
  skipDuplicates: true,
  albumId: "",
  developPresetId: "",
  artist: "",
  copyright: "",
  keywords: "",
};

/** Settings from storage (or another device): every field checked, defaults for the rest. */
export function normalizeImportSettings(value: unknown): ImportSettings {
  const s = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const text = (key: keyof ImportSettings) => (typeof s[key] === "string" ? (s[key] as string) : (DEFAULT_IMPORT_SETTINGS[key] as string));
  return {
    folder: text("folder"),
    rename: text("rename"),
    skipDuplicates: typeof s.skipDuplicates === "boolean" ? s.skipDuplicates : DEFAULT_IMPORT_SETTINGS.skipDuplicates,
    albumId: text("albumId"),
    developPresetId: text("developPresetId"),
    artist: text("artist"),
    copyright: text("copyright"),
    keywords: text("keywords"),
  };
}

/** Presets from storage: malformed entries are dropped, settings are normalised. */
export function normalizeImportPresets(value: unknown): ImportPreset[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const presets: ImportPreset[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) continue;
    const { id, name, settings } = entry as Record<string, unknown>;
    if (typeof id !== "string" || !id || seen.has(id) || typeof name !== "string" || !name.trim()) continue;
    seen.add(id);
    presets.push({ id, name: name.trim(), settings: normalizeImportSettings(settings) });
  }
  return presets;
}

/** The keywords typed in the dialog as a list (trimmed, empty entries dropped). */
export function keywordList(keywords: string): string[] {
  return keywords
    .split(",")
    .map((k) => k.trim())
    .filter(Boolean);
}
