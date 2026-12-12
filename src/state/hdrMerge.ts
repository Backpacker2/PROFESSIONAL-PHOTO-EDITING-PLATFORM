"use client";

import { create } from "zustand";
import { getOriginal } from "@/modules/catalog/repository";
import type { Photo } from "@/modules/catalog/types";
import { mergeInWorker } from "@/modules/hdr/hdrTask";
import { MAX_HDR_PHOTOS, MIN_HDR_PHOTOS, type HdrOptions } from "@/modules/hdr/merge";
import { decodeForDevelop } from "@/modules/import/decode";
import { useCatalog } from "./catalogStore";
import { getDb } from "./db";
import { useView } from "./viewStore";

/**
 * Long-side size HDR merges work at. Several full-resolution float copies of each exposure
 * would need gigabytes of memory in the browser; 4096 px keeps a 3-exposure merge under about
 * 1 GB while staying well above screen and most print sizes.
 */
export const HDR_MAX_SIZE = 4096;

/** Which photos the HDR merge dialog is open for (null: closed). */
export const useHdrDialog = create<{ photoIds: string[] | null; open(ids: string[]): void; close(): void }>((set) => ({
  photoIds: null,
  open: (photoIds) => set({ photoIds }),
  close: () => set({ photoIds: null }),
}));

export function hdrSelectionProblem(count: number): string | null {
  if (count < MIN_HDR_PHOTOS) return `Select ${MIN_HDR_PHOTOS} to ${MAX_HDR_PHOTOS} exposures of the same scene to merge them to HDR.`;
  if (count > MAX_HDR_PHOTOS) return `HDR merge takes at most ${MAX_HDR_PHOTOS} exposures; ${count} are selected.`;
  return null;
}

/**
 * Merges the photos into a new HDR photo (a floating-point TIFF in the catalog, next to the
 * first photo) and returns it. `onProgress` gets a short description of each step.
 */
export async function mergeToHdr(photos: Photo[], options: HdrOptions, onProgress: (step: string) => void): Promise<Photo> {
  const problem = hdrSelectionProblem(photos.length);
  if (problem) throw new Error(problem);
  const db = await getDb();
  const images = [];
  for (let i = 0; i < photos.length; i++) {
    onProgress(`Decoding ${i + 1} of ${photos.length}…`);
    const blob = await getOriginal(db, photos[i]);
    if (!blob) throw new Error(`The original of ${photos[i].fileName} is missing.`);
    images.push((await decodeForDevelop(blob, photos[i].kind, HDR_MAX_SIZE)).image);
  }
  onProgress(options.align ? "Aligning and merging…" : "Merging…");
  const first = photos[0];
  const response = await mergeInWorker({
    images,
    options,
    meta: { make: first.metadata.make, model: first.metadata.model, captureDate: first.metadata.captureDate },
  });
  if (!response.ok) throw new Error(response.error);

  onProgress("Adding to the catalog…");
  const dot = first.fileName.lastIndexOf(".");
  const name = `${dot > 0 ? first.fileName.slice(0, dot) : first.fileName}-HDR.tif`;
  const catalog = useCatalog.getState();
  const report = await catalog.importFiles([{ name, blob: new Blob([response.bytes as BlobPart], { type: "image/tiff" }) }], {
    folder: first.folder,
    skipDuplicates: false,
  });
  catalog.dismissImportReport();
  const merged = report.imported[0];
  if (!merged) throw new Error(report.failed[0]?.error ?? "The merged photo could not be added to the catalog.");
  useView.getState().select(merged.id, "replace");
  return merged;
}
