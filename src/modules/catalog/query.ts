import { localFieldsAsUtc, parseWallClock } from "@/lib/time";
import type { ColorLabel, FileKind, Photo, PickFlag, SmartRule } from "./types";

/**
 * Pure filtering and sorting of catalog photos. Used by the library grid, the filter bar,
 * smart collections and AI search.
 */

export interface PhotoFilter {
  /** Free text: matches file name, camera, lens, keywords, folder and AI labels. */
  text?: string;
  albumId?: string;
  folder?: string;
  kinds?: FileKind[];
  minRating?: number;
  flag?: PickFlag | "unflagged";
  colorLabel?: ColorLabel;
  favorite?: boolean;
  /** Camera name as cameraName gives it (whole name, any case). */
  camera?: string;
  /** Lens name (whole name, any case). */
  lens?: string;
  /** Ranges, both ends included; shutter speeds in seconds. */
  isoMin?: number;
  isoMax?: number;
  apertureMin?: number;
  apertureMax?: number;
  shutterMin?: number;
  shutterMax?: number;
  focalMin?: number;
  focalMax?: number;
  /** Capture time range in the capture-date encoding (src/lib/time.ts), both ends included. */
  dateFrom?: number;
  dateTo?: number;
  /** Include photos that are in the trash (default: only non-deleted). */
  trash?: boolean;
}

export type SortKey = "captureDate" | "importedAt" | "fileName" | "rating" | "fileSize";

export function cameraName(photo: Photo): string {
  const { make = "", model = "" } = photo.metadata;
  return model.toLowerCase().startsWith(make.toLowerCase()) ? model : `${make} ${model}`.trim();
}

function searchableText(photo: Photo): string {
  return [
    photo.fileName,
    cameraName(photo),
    photo.metadata.lens,
    photo.folder,
    photo.copyName,
    ...(photo.metadata.keywords ?? []),
    ...(photo.aiLabels ?? []),
    photo.metadata.title,
    photo.metadata.caption,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

/**
 * When a photo was taken, in the capture-date encoding (wall clock as UTC); photos without a
 * capture date count from their import, whose time is a real instant and is re-encoded.
 */
export function captureTime(photo: Photo): number | undefined {
  return photo.metadata.captureDate ?? localFieldsAsUtc(new Date(photo.importedAt));
}

/** The camera names of `photos`, sorted, each once (photos without camera data left out). */
export function cameraNames(photos: readonly Photo[]): string[] {
  return distinctNames(photos, cameraName);
}

/** The lens names of `photos`, sorted, each once (photos without a lens name left out). */
export function lensNames(photos: readonly Photo[]): string[] {
  return distinctNames(photos, (p) => p.metadata.lens?.trim() ?? "");
}

function distinctNames(photos: readonly Photo[], nameOf: (photo: Photo) => string): string[] {
  const names = new Map<string, string>();
  for (const p of photos) {
    if (p.deletedAt) continue;
    const name = nameOf(p);
    if (name && !names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
  }
  return [...names.values()].sort((a, b) => a.localeCompare(b));
}

function inRange(value: number | undefined, min?: number, max?: number): boolean {
  if (min === undefined && max === undefined) return true;
  if (value === undefined) return false;
  return (min === undefined || value >= min) && (max === undefined || value <= max);
}

export function matchesFilter(photo: Photo, f: PhotoFilter): boolean {
  if (f.trash ? !photo.deletedAt : photo.deletedAt) return false;
  if (f.text) {
    const haystack = searchableText(photo);
    const terms = f.text.toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.every((t) => haystack.includes(t))) return false;
  }
  if (f.albumId && !photo.albumIds.includes(f.albumId)) return false;
  if (f.folder !== undefined && !(photo.folder === f.folder || photo.folder.startsWith(`${f.folder}/`))) return false;
  if (f.kinds && f.kinds.length > 0 && !f.kinds.includes(photo.kind)) return false;
  if (f.minRating !== undefined && photo.rating < f.minRating) return false;
  if (f.flag !== undefined) {
    if (f.flag === "unflagged" ? photo.flag !== null : photo.flag !== f.flag) return false;
  }
  if (f.colorLabel !== undefined && photo.colorLabel !== f.colorLabel) return false;
  if (f.favorite !== undefined && photo.favorite !== f.favorite) return false;
  if (f.camera && cameraName(photo).toLowerCase() !== f.camera.toLowerCase()) return false;
  if (f.lens && (photo.metadata.lens ?? "").trim().toLowerCase() !== f.lens.trim().toLowerCase()) return false;
  const m = photo.metadata;
  if (!inRange(m.iso, f.isoMin, f.isoMax)) return false;
  if (!inRange(m.aperture, f.apertureMin, f.apertureMax)) return false;
  if (!inRange(m.shutter, f.shutterMin && f.shutterMin * (1 - SHUTTER_TOLERANCE), f.shutterMax && f.shutterMax * (1 + SHUTTER_TOLERANCE))) return false;
  if (!inRange(m.focalLength, f.focalMin, f.focalMax)) return false;
  if (!inRange(captureTime(photo), f.dateFrom, f.dateTo)) return false;
  return true;
}

export function sortPhotos(photos: Photo[], key: SortKey, descending = false): Photo[] {
  const value = (p: Photo): number | string => {
    switch (key) {
      case "captureDate":
        return p.metadata.captureDate ?? p.importedAt;
      case "importedAt":
        return p.importedAt;
      case "fileName":
        return p.fileName.toLowerCase();
      case "rating":
        return p.rating;
      case "fileSize":
        return p.fileSize;
    }
  };
  const sorted = [...photos].sort((a, b) => {
    const va = value(a);
    const vb = value(b);
    if (va < vb) return -1;
    if (va > vb) return 1;
    return a.fileName.localeCompare(b.fileName);
  });
  return descending ? sorted.reverse() : sorted;
}

function ruleValue(photo: Photo, field: SmartRule["field"], edited: boolean): string | number | boolean | undefined {
  const m = photo.metadata;
  switch (field) {
    case "fileName":
      return photo.fileName;
    case "kind":
      return photo.kind;
    case "rating":
      return photo.rating;
    case "flag":
      return photo.flag ?? "none";
    case "colorLabel":
      return photo.colorLabel ?? "none";
    case "favorite":
      return photo.favorite;
    case "camera":
      return cameraName(photo);
    case "lens":
      return m.lens;
    case "iso":
      return m.iso;
    case "aperture":
      return m.aperture;
    case "shutter":
      return m.shutter;
    case "focalLength":
      return m.focalLength;
    case "captureDate":
      return captureTime(photo);
    case "keyword":
      return [...(m.keywords ?? []), ...(photo.aiLabels ?? [])].join("\n");
    case "folder":
      return photo.folder;
    case "edited":
      return edited;
  }
}

/**
 * Exposure times are fractions (1/3 s): one typed as "1/3" may differ from the stored value (a
 * rounded decimal, as some tools write it) in the last digits. Relative tolerance for comparing them.
 */
const SHUTTER_TOLERANCE = 1e-6;

export function matchesRule(photo: Photo, rule: SmartRule, edited = false): boolean {
  const actual = ruleValue(photo, rule.field, edited);
  const expected = rule.value;
  const slack = rule.field === "shutter" && typeof expected === "number" ? expected * SHUTTER_TOLERANCE : 0;
  const same = (a: unknown, b: unknown) => (typeof a === "number" && typeof b === "number" ? Math.abs(a - b) <= slack : a === b);
  switch (rule.op) {
    case "eq":
      return typeof actual === "string" && typeof expected === "string"
        ? actual.toLowerCase() === expected.toLowerCase()
        : same(actual, expected);
    case "neq":
      return typeof actual === "string" && typeof expected === "string"
        ? actual.toLowerCase() !== expected.toLowerCase()
        : !same(actual, expected);
    case "gte":
      return typeof actual === "number" && typeof expected === "number" && actual >= expected - slack;
    case "lte":
      return typeof actual === "number" && typeof expected === "number" && actual <= expected + slack;
    case "contains":
      return String(actual ?? "").toLowerCase().includes(String(expected).toLowerCase());
    case "notContains":
      return !String(actual ?? "").toLowerCase().includes(String(expected).toLowerCase());
  }
}

/** Evaluates a smart collection. `editedIds` lists photos that have non-default edits. */
export function matchesSmartCollection(
  photo: Photo,
  rules: SmartRule[],
  match: "all" | "any",
  editedIds: ReadonlySet<string> = new Set(),
): boolean {
  if (photo.deletedAt) return false;
  if (rules.length === 0) return true;
  const edited = editedIds.has(photo.id);
  return match === "all" ? rules.every((r) => matchesRule(photo, r, edited)) : rules.some((r) => matchesRule(photo, r, edited));
}

/** Collapses stacks: only the stack cover (or the first member) is shown. */
export function collapseStacks(photos: Photo[]): Photo[] {
  const seen = new Set<string>();
  const covers = new Set(photos.filter((p) => p.stackId && p.stackTop).map((p) => p.stackId!));
  return photos.filter((p) => {
    if (!p.stackId) return true;
    if (covers.has(p.stackId)) return !!p.stackTop;
    if (seen.has(p.stackId)) return false;
    seen.add(p.stackId);
    return true;
  });
}

/**
 * Parses an exposure time as photographers write it: "1/250", "1/250 s", "0.5", "2\"", "2s".
 * Returns seconds, or undefined for anything else.
 */
export function parseShutter(text: string): number | undefined {
  const t = text.trim().replace(/\s*(s|sec|")$/i, "");
  const fraction = /^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/.exec(t);
  const seconds = fraction ? Number(fraction[1]) / Number(fraction[2]) : /^\d+(?:\.\d+)?$/.test(t) ? Number(t) : NaN;
  return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
}

/**
 * A capture-date rule's value for a calendar day ("2024-06-16"), in the capture-date encoding
 * (src/lib/time.ts): "on or after" starts at the day's first millisecond, "on or before" ends at
 * its last, so both include the day itself.
 */
export function dateRuleValue(day: string, op: "gte" | "lte"): number | undefined {
  const start = /^\d{4}-\d{2}-\d{2}$/.test(day) ? parseWallClock(day) : undefined;
  if (start === undefined) return undefined;
  return op === "gte" ? start : start + 24 * 60 * 60 * 1000 - 1;
}

/** The calendar day ("2024-06-16") a capture-date rule's value falls on. */
export function dateRuleDay(value: number): string {
  return new Date(value).toISOString().slice(0, 10);
}

/** Formats an exposure time the way photographers read it (1/250, 0.5", 2"). */
export function formatShutter(seconds?: number): string {
  if (!seconds || seconds <= 0) return "";
  if (seconds >= 0.3) return `${Number(seconds.toFixed(1))}"`;
  return `1/${Math.round(1 / seconds)}`;
}
