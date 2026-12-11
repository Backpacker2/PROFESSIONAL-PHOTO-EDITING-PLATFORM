/**
 * File naming templates, shared by import (auto rename), batch rename and export.
 *
 * Tokens:
 *   {name}       original file name without extension
 *   {ext}        original extension (lowercase, without dot)
 *   {seq} {seq:4} running number, optionally zero-padded to N digits
 *   {date}       capture date as YYYYMMDD    {date:YYYY-MM-DD} custom pattern (YYYY, MM, DD, hh, mm, ss)
 *   {camera}     camera model
 *   {folder}     folder name
 *   {title}      photo title
 */

export interface NamingContext {
  fileName: string;
  sequence: number;
  captureDate?: number;
  camera?: string;
  folder?: string;
  title?: string;
}

/** Widest {seq:N} padding: wider makes no sense and huge widths would freeze or crash. */
export const MAX_SEQUENCE_WIDTH = 10;
/** Longest generated file name in UTF-8 bytes (file systems allow 255, leaving room for an extension). */
export const MAX_NAME_BYTES = 200;

/** Cuts `text` to at most `maxBytes` of UTF-8, never inside a character. */
export function truncateUtf8(text: string, maxBytes: number): string {
  let bytes = 0;
  let out = "";
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    const size = cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    if (bytes + size > maxBytes) break;
    bytes += size;
    out += ch;
  }
  return out;
}

function pad(n: number, width: number): string {
  return String(n).padStart(width, "0");
}

function formatDate(time: number, pattern: string): string {
  const d = new Date(time);
  return pattern
    .replace(/YYYY/g, String(d.getUTCFullYear()))
    .replace(/MM/g, pad(d.getUTCMonth() + 1, 2))
    .replace(/DD/g, pad(d.getUTCDate(), 2))
    .replace(/hh/g, pad(d.getUTCHours(), 2))
    .replace(/mm/g, pad(d.getUTCMinutes(), 2))
    .replace(/ss/g, pad(d.getUTCSeconds(), 2));
}

/** Replaces characters that are invalid in file names on Windows, macOS or Linux; limits the length. */
export function sanitizeFileName(name: string): string {
  const cleaned = name
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ")
    .trim();
  return truncateUtf8(cleaned, MAX_NAME_BYTES).trim().replace(/^\.+/, "") || "untitled";
}

/** Replaces the template tokens without any file-name cleaning (used for folder paths). */
export function expandTokens(template: string, ctx: NamingContext): string {
  const dot = ctx.fileName.lastIndexOf(".");
  const base = dot > 0 ? ctx.fileName.slice(0, dot) : ctx.fileName;
  const ext = dot > 0 ? ctx.fileName.slice(dot + 1).toLowerCase() : "";
  const out = template.replace(/\{(\w+)(?::([^}]+))?\}/g, (match, token: string, arg?: string) => {
    switch (token) {
      case "name":
        return base;
      case "ext":
        return ext;
      case "seq":
        return pad(ctx.sequence, Math.min(MAX_SEQUENCE_WIDTH, arg ? Number(arg) || 1 : 1));
      case "date":
        return ctx.captureDate ? formatDate(ctx.captureDate, arg ?? "YYYYMMDD") : "nodate";
      case "camera":
        return ctx.camera ?? "camera";
      case "folder":
        return ctx.folder?.split("/").pop() ?? "";
      case "title":
        return ctx.title ?? base;
      default:
        return match;
    }
  });
  return out;
}

/** Expands a naming template into a safe file name. */
export function applyNamingTemplate(template: string, ctx: NamingContext): string {
  return sanitizeFileName(expandTokens(template, ctx));
}

/**
 * Makes names unique within a batch (case-insensitively) by appending -2, -3… A generated
 * name is checked too, so it never collides with a name that is already in the batch.
 */
export function uniqueNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((name) => {
    const dot = name.lastIndexOf(".");
    let candidate = name;
    for (let n = 2; used.has(candidate.toLowerCase()); n++) {
      candidate = dot > 0 ? `${name.slice(0, dot)}-${n}${name.slice(dot)}` : `${name}-${n}`;
    }
    used.add(candidate.toLowerCase());
    return candidate;
  });
}
