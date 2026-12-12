"use client";

import { create } from "zustand";
import { getOriginal } from "@/modules/catalog/repository";
import { developsAsRaw, type Photo } from "@/modules/catalog/types";
import { mergeInWorker } from "@/modules/hdr/hdrTask";
import { MAX_HDR_PHOTOS, MIN_HDR_PHOTOS, type HdrOptions } from "@/modules/hdr/merge";
import { decodeForDevelop } from "@/modules/import/decode";
import { useCatalog } from "./catalogStore";
import { getDb } from "./db";
import { useView } from "./viewStore";

/** Longest side HDR merges work at. */
export const HDR_MAX_SIZE = 4096;
/**
 * Pixels of all exposures together: each exposure is held as 32-bit floats (16 bytes a pixel)
 * until it is merged, so this keeps a merge to roughly 1 GB however many exposures there are.
 */
export const HDR_PIXEL_BUDGET = 36_000_000;

/** Long side to decode each of `count` exposures of `photo`'s size at, within the budgets. */
export function hdrDecodeSize(photo: Pick<Photo, "width" | "height">, count: number): number {
  const long = Math.max(photo.width, photo.height);
  if (!long) return Math.min(HDR_MAX_SIZE, Math.floor(Math.sqrt(HDR_PIXEL_BUDGET / count)));
  const scale = Math.min(1, Math.sqrt(HDR_PIXEL_BUDGET / count / (photo.width * photo.height)));
  return Math.max(256, Math.min(HDR_MAX_SIZE, Math.floor(long * scale)));
}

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
export async function mergeToHdr(photos: Photo[], options: HdrOptions, onProgress: (step: string) => void, signal?: AbortSignal): Promise<Photo> {
  const problem = hdrSelectionProblem(photos.length);
  if (problem) throw new Error(problem);
  const db = await getDb();
  const images = [];
  const size = hdrDecodeSize(photos[0], photos.length);
  for (let i = 0; i < photos.length; i++) {
    signal?.throwIfAborted();
    onProgress(`Decoding ${i + 1} of ${photos.length}…`);
    const blob = await getOriginal(db, photos[i]);
    if (!blob) throw new Error(`The original of ${photos[i].fileName} is missing.`);
    images.push((await decodeForDevelop(blob, photos[i].kind, size)).image);
  }
  onProgress(options.align ? "Aligning and merging…" : "Merging…");
  const first = photos[0];
  const response = await mergeInWorker(
    {
      images,
      options,
      meta: {
        make: first.metadata.make,
        model: first.metadata.model,
        captureDate: first.metadata.captureDate,
        // RAW brackets stay scene-referred: the result is developed like a RAW file.
        sceneReferred: photos.every(developsAsRaw),
      },
    },
    signal,
  );
  if (!response.ok) throw new Error(response.error);

  signal?.throwIfAborted();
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
