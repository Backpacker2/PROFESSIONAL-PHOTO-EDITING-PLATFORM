import { unzipSync } from "fflate";
import { createId } from "@/lib/id";
import { isTiff } from "@/lib/tiff";
import { convertLightroomSettings, nativeReport } from "./convert";
import { parseDngPreset } from "./dng";
import { parseLrTemplate } from "./lrtemplate";
import { parsePepPreset } from "./pepFormat";
import type { LightroomPresetData, Preset, PresetFormat } from "./types";
import { parseXmpPreset } from "./xmp";

/**
 * Preset import pipeline: detect format → parse → convert → compatibility report.
 * Works on raw bytes so it can be fed from a file picker, drag-and-drop, folders or cloud files.
 * The caller stores `originalBytes` unchanged next to the resulting preset.
 */

export interface PresetFileInput {
  /** File name, may include a relative folder path ("Film/Kodak.xmp"). */
  name: string;
  bytes: Uint8Array;
}

export interface PresetImportItem {
  /** Path of the file, including the ZIP name for files inside an archive. */
  path: string;
  status: "imported" | "failed" | "skipped";
  format?: PresetFormat;
  preset?: Preset;
  /** The untouched source file, to be stored with the preset. */
  originalBytes?: Uint8Array;
  error?: string;
}

/** Safety limits against oversized uploads and ZIP bombs. */
export const IMPORT_LIMITS = {
  maxFileBytes: 100 * 1024 * 1024,
  maxZipEntries: 5000,
  maxZipTotalBytes: 500 * 1024 * 1024,
  maxZipDepth: 2,
};

const PRESET_EXTENSIONS = ["xmp", "dng", "lrtemplate", "pepreset", "zip"];

export function extensionOf(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name;
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

function isZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

/** Determines the preset format from content (not just the extension). */
export function detectFormat(name: string, bytes: Uint8Array): PresetFormat | "zip" | null {
  if (isZip(bytes)) return "zip";
  if (isTiff(bytes)) return "dng";
  const head = new TextDecoder("utf-8").decode(bytes.subarray(0, 4096)).replace(/^﻿/, "").trimStart();
  if (head.startsWith("{") && head.includes('"pep-preset"')) return "pep";
  if (head.startsWith("<") && (head.includes("xmpmeta") || head.includes("rdf:RDF") || head.includes("camera-raw-settings")))
    return "xmp";
  if (/^(s\s*=\s*\{|return\s*\{|\{)/.test(head) || extensionOf(name) === "lrtemplate") return "lrtemplate";
  return null;
}

function parseByFormat(format: PresetFormat, name: string, bytes: Uint8Array): LightroomPresetData | Preset {
  const text = () => new TextDecoder("utf-8").decode(bytes).replace(/^﻿/, "");
  switch (format) {
    case "xmp":
      return parseXmpPreset(text(), name);
    case "dng":
      return parseDngPreset(bytes, name);
    case "lrtemplate":
      return parseLrTemplate(text(), name);
    case "pep":
      return parsePepPreset(text());
  }
}

function folderOf(path: string): string | undefined {
  const parts = path.split(/[\\/]/).filter(Boolean);
  // The last folder is the most specific group ("Presets/Film/Kodak.xmp" → "Film").
  return parts.length > 1 ? parts[parts.length - 2] : undefined;
}

/** Builds a library preset from parsed Lightroom data. */
export function presetFromLightroom(data: LightroomPresetData, format: PresetFormat, path: string): Preset {
  const { settings, adaptive, report } = convertLightroomSettings(data.settings);
  const now = Date.now();
  return {
    id: createId(),
    name: data.name,
    group: data.group ?? folderOf(path) ?? "Imported",
    category: "Imported",
    favorite: false,
    createdAt: now,
    updatedAt: now,
    supportsAmount: data.supportsAmount,
    settings,
    adaptive,
    source: {
      format,
      fileName: path.split(/[\\/]/).pop() ?? path,
      lightroomSettings: data.settings,
      uuid: data.uuid,
    },
    compatibility: report,
  };
}

/** Shared budget for one importPresetFiles call, so nested ZIPs cannot multiply the limits. */
interface ImportBudget {
  entries: number;
  bytes: number;
}

function importOne(path: string, bytes: Uint8Array, depth: number, out: PresetImportItem[], budget: ImportBudget): void {
  if (bytes.length > IMPORT_LIMITS.maxFileBytes) {
    out.push({ path, status: "failed", error: "File is larger than the 100 MB import limit." });
    return;
  }
  const format = detectFormat(path, bytes);
  if (format === "zip") {
    importZip(path, bytes, depth, out, budget);
    return;
  }
  if (!format) {
    out.push({ path, status: "skipped", error: "Not a recognised preset file (XMP, DNG, LRTemplate, ZIP)." });
    return;
  }
  try {
    const parsed = parseByFormat(format, path, bytes);
    const preset = "id" in parsed ? parsed : presetFromLightroom(parsed, format, path);
    if (preset.compatibility === undefined) preset.compatibility = nativeReport();
    out.push({ path, status: "imported", format, preset, originalBytes: bytes });
  } catch (error) {
    out.push({ path, status: "failed", format, error: (error as Error).message });
  }
}

function importZip(path: string, bytes: Uint8Array, depth: number, out: PresetImportItem[], budget: ImportBudget): void {
  if (depth >= IMPORT_LIMITS.maxZipDepth) {
    out.push({ path, status: "skipped", error: "Nested ZIP archives deeper than two levels are not opened." });
    return;
  }
  let entries: Record<string, Uint8Array>;
  // Count against the whole import, then commit only if this archive opens successfully.
  let total = budget.bytes;
  let count = budget.entries;
  try {
    entries = unzipSync(bytes, {
      filter: (file) => {
        if (file.name.endsWith("/") || isJunk(file.name)) return false;
        if (!PRESET_EXTENSIONS.includes(extensionOf(file.name))) return false;
        count++;
        total += file.originalSize;
        if (count > IMPORT_LIMITS.maxZipEntries || total > IMPORT_LIMITS.maxZipTotalBytes) {
          throw new Error("The ZIP archive is too large to import safely.");
        }
        return true;
      },
    });
  } catch (error) {
    out.push({ path, status: "failed", error: `Could not open ZIP: ${(error as Error).message}` });
    return;
  }
  budget.entries = count;
  budget.bytes = total;
  const names = Object.keys(entries).sort();
  if (names.length === 0) {
    out.push({ path, status: "skipped", error: "The ZIP archive contains no preset files." });
    return;
  }
  for (const name of names) importOne(`${path}/${name}`, entries[name], depth + 1, out, budget);
}

/** macOS resource forks, hidden files and similar archive clutter. */
function isJunk(name: string): boolean {
  return name.startsWith("__MACOSX/") || name.split("/").some((part) => part.startsWith("."));
}

/** Imports any mix of preset files and ZIP archives. Never throws; failures are reported per file. */
export function importPresetFiles(files: PresetFileInput[]): PresetImportItem[] {
  const out: PresetImportItem[] = [];
  const budget: ImportBudget = { entries: 0, bytes: 0 };
  for (const file of files) importOne(file.name, file.bytes, 0, out, budget);
  return out;
}
