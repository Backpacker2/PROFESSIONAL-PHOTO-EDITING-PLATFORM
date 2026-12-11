import { entryBytes, findEntry, readTiff, TAG_XMP } from "@/lib/tiff";
import type { LightroomPresetData } from "./types";
import { parseXmpPreset, stripExtension } from "./xmp";

/**
 * DNG presets (as shared by Lightroom mobile users) are ordinary DNG photos whose
 * embedded XMP packet (TIFF tag 700) carries the develop settings.
 * The original DNG file is stored unchanged by the caller; this function only reads it.
 */
export function readDngXmp(bytes: Uint8Array): string {
  const tiff = readTiff(bytes);
  const entry = findEntry(tiff, TAG_XMP);
  if (!entry) throw new Error("This DNG file has no embedded XMP settings (TIFF tag 700).");
  return new TextDecoder("utf-8").decode(entryBytes(tiff, entry));
}

export function parseDngPreset(bytes: Uint8Array, fileName = "Untitled.dng"): LightroomPresetData {
  const xmp = readDngXmp(bytes);
  const preset = parseXmpPreset(xmp, fileName);
  // DNG photos rarely carry crs:Name; the file name is the preset name users expect.
  if (!preset.settings.Name) preset.name = stripExtension(fileName);
  return preset;
}
