import { formatShutter } from "@/modules/catalog/query";
import type { Photo } from "@/modules/catalog/types";

/** Capture dates are wall-clock times encoded as UTC, so they are always formatted in UTC. */
export function formatCaptureDate(time?: number): string {
  if (!time) return "";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(time);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** "ISO 400 · f/2.8 · 1/250 · 50 mm" */
export function exposureSummary(photo: Photo): string {
  const m = photo.metadata;
  return [
    m.iso ? `ISO ${m.iso}` : "",
    m.aperture ? `f/${Number(m.aperture.toFixed(1))}` : "",
    formatShutter(m.shutter),
    m.focalLength ? `${Math.round(m.focalLength)} mm` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
