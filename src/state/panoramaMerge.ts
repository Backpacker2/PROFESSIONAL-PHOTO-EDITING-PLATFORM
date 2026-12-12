"use client";

import { create } from "zustand";
import { developsAsRaw, type Photo } from "@/modules/catalog/types";
import { stitchInWorker } from "@/modules/panorama/panoramaTask";
import { MAX_PANORAMA_PHOTOS, MIN_PANORAMA_PHOTOS, type PanoramaOptions } from "@/modules/panorama/stitch";
import { addMergedPhoto, decodeOriginals, decodeSizeWithin, mergedMetadata } from "./mergeSteps";

/** Longest side each frame is stitched at. */
export const PANORAMA_FRAME_SIZE = 3000;
/**
 * Pixels of all frames together (each held as 32-bit floats, 16 bytes a pixel: 30 MP ≈ 480 MB).
 * With the output (20 MP ≈ 320 MB, cropped in place) the worker peaks at about 0.8 GB; the frames
 * are released before the TIFF is encoded.
 */
export const PANORAMA_PIXEL_BUDGET = 30_000_000;
/** Largest panorama made; wider ones are rendered at a reduced scale. */
export const PANORAMA_MAX_OUTPUT = 20_000_000;

/** Long side to decode each of `count` frames of `photo`'s size at, within the budgets. */
export function panoramaDecodeSize(photo: Pick<Photo, "width" | "height">, count: number): number {
  return decodeSizeWithin(photo, count, PANORAMA_FRAME_SIZE, PANORAMA_PIXEL_BUDGET);
}

/** Which photos the panorama dialog is open for (null: closed). */
export const usePanoramaDialog = create<{ photoIds: string[] | null; open(ids: string[]): void; close(): void }>((set) => ({
  photoIds: null,
  open: (photoIds) => set({ photoIds }),
  close: () => set({ photoIds: null }),
}));

export function panoramaSelectionProblem(count: number): string | null {
  if (count < MIN_PANORAMA_PHOTOS) return `Select ${MIN_PANORAMA_PHOTOS} to ${MAX_PANORAMA_PHOTOS} overlapping photos to merge them to a panorama.`;
  if (count > MAX_PANORAMA_PHOTOS) return `Panorama merge takes at most ${MAX_PANORAMA_PHOTOS} photos; ${count} are selected.`;
  return null;
}

export interface PanoramaOutcome {
  photo: Photo;
  /** File names of selected photos that overlapped none of the others and were left out. */
  leftOut: string[];
}

/**
 * Stitches the photos into a new panorama (a floating-point TIFF in the catalog, next to the
 * first photo). `onProgress` gets a short description of each step.
 */
export async function mergeToPanorama(
  photos: Photo[],
  options: Omit<PanoramaOptions, "maxOutputPixels">,
  onProgress: (step: string) => void,
  signal?: AbortSignal,
): Promise<PanoramaOutcome> {
  const problem = panoramaSelectionProblem(photos.length);
  if (problem) throw new Error(problem);
  // Every frame is decoded to the same long side, so frames from one camera and zoom setting share a scale
  // (the feature matcher does not handle scale changes).
  const images = await decodeOriginals(photos, panoramaDecodeSize(photos[0], photos.length), onProgress, signal);
  onProgress("Finding overlaps and stitching…");
  const response = await stitchInWorker(
    { images, options: { ...options, maxOutputPixels: PANORAMA_MAX_OUTPUT }, meta: mergedMetadata(photos, developsAsRaw) },
    signal,
  );
  if (!response.ok) throw new Error(response.error);
  signal?.throwIfAborted();
  onProgress("Adding to the catalog…");
  const photo = await addMergedPhoto(photos[0], "-Pano", response.bytes, signal);
  const used = new Set(response.used);
  return { photo, leftOut: photos.filter((_, i) => !used.has(i)).map((p) => p.fileName) };
}
