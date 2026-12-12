"use client";

import { create } from "zustand";
import { developsAsRaw, type Photo } from "@/modules/catalog/types";
import { mergeInWorker } from "@/modules/hdr/hdrTask";
import { MAX_HDR_PHOTOS, MIN_HDR_PHOTOS, type HdrOptions } from "@/modules/hdr/merge";
import { addMergedPhoto, decodeOriginals, decodeSizeWithin, mergedMetadata } from "./mergeSteps";

/** Longest side HDR merges work at. */
export const HDR_MAX_SIZE = 4096;
/**
 * Pixels of all exposures together: each exposure is held as 32-bit floats (16 bytes a pixel)
 * until it is merged, so this keeps a merge to roughly 1 GB however many exposures there are.
 */
export const HDR_PIXEL_BUDGET = 36_000_000;

/** Long side to decode each of `count` exposures of `photo`'s size at, within the budgets. */
export function hdrDecodeSize(photo: Pick<Photo, "width" | "height">, count: number): number {
  return decodeSizeWithin(photo, count, HDR_MAX_SIZE, HDR_PIXEL_BUDGET);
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
  const images = await decodeOriginals(photos, hdrDecodeSize(photos[0], photos.length), onProgress, signal);
  onProgress(options.align ? "Aligning and merging…" : "Merging…");
  // RAW brackets stay scene-referred: the result is developed like a RAW file.
  const response = await mergeInWorker({ images, options, meta: mergedMetadata(photos, developsAsRaw) }, signal);
  if (!response.ok) throw new Error(response.error);
  signal?.throwIfAborted();
  onProgress("Adding to the catalog…");
  return addMergedPhoto(photos[0], "-HDR", response.bytes, signal);
}
