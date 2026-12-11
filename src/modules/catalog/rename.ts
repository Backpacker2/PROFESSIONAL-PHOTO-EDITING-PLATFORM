import { expandTokens, sanitizeFileName, uniqueNames } from "@/lib/naming";
import type { Photo } from "./types";

/** Preset templates offered by the rename dialog (tokens: see src/lib/naming.ts). */
export const RENAME_TEMPLATES: ReadonlyArray<{ label: string; template: string }> = [
  { label: "Name - sequence", template: "{name}-{seq:3}" },
  { label: "Date - sequence", template: "{date:YYYY-MM-DD}-{seq:3}" },
  { label: "Folder - sequence", template: "{folder}-{seq:3}" },
  { label: "Camera - date - sequence", template: "{camera}-{date}-{seq:4}" },
  { label: "Title", template: "{title}" },
];

export interface RenamePlan {
  id: string;
  from: string;
  to: string;
}

/**
 * New file names for `photos` (in this order) under a naming template. The original extension
 * is kept (a template that already ends in it, e.g. "{name}.{ext}", does not get it twice); names are made unique within the batch (case-insensitively) with -2, -3…
 * Only the catalog name changes: original files are never touched.
 */
export function planRename(photos: readonly Photo[], template: string, start = 1): RenamePlan[] {
  const names = photos.map((photo, i) => {
    const expanded = expandTokens(template, {
      fileName: photo.fileName,
      sequence: start + i,
      captureDate: photo.metadata.captureDate,
      camera: photo.metadata.model,
      folder: photo.folder,
      title: photo.metadata.title,
    });
    const dot = photo.fileName.lastIndexOf(".");
    const ext = dot > 0 ? photo.fileName.slice(dot + 1).toLowerCase() : "";
    if (!ext) return sanitizeFileName(expanded);
    // The extension is removed before the length limit, so a long name never loses it.
    const bare = expanded.toLowerCase().endsWith(`.${ext}`) ? expanded.slice(0, -ext.length - 1) : expanded;
    return `${sanitizeFileName(bare)}.${ext}`;
  });
  return uniqueNames(names).map((to, i) => ({ id: photos[i].id, from: photos[i].fileName, to }));
}
