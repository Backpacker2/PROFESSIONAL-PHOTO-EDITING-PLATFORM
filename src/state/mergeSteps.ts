"use client";

import { getOriginal } from "@/modules/catalog/repository";
import type { Photo } from "@/modules/catalog/types";
import type { FloatImage } from "@/modules/develop/pipeline/image";
import { decodeForDevelop } from "@/modules/import/decode";
import { useCatalog } from "./catalogStore";
import { getDb } from "./db";
import { useView } from "./viewStore";

/**
 * Steps shared by the merges that make a new photo from several (HDR, panorama): decoding the
 * originals, and adding the result to the catalog next to the first photo.
 */

/** Long side to decode each of `count` photos of `photo`'s size at: at most `maxSize`, all within `budget` pixels. */
export function decodeSizeWithin(photo: Pick<Photo, "width" | "height">, count: number, maxSize: number, budget: number): number {
  const long = Math.max(photo.width, photo.height);
  if (!long) return Math.min(maxSize, Math.floor(Math.sqrt(budget / count)));
  const scale = Math.min(1, Math.sqrt(budget / count / (photo.width * photo.height)));
  return Math.max(256, Math.min(maxSize, Math.floor(long * scale)));
}

/** Decodes the photos' originals to linear images of at most `size` px on the long side. */
export async function decodeOriginals(photos: Photo[], size: number, onProgress: (step: string) => void, signal?: AbortSignal): Promise<FloatImage[]> {
  const db = await getDb();
  const images: FloatImage[] = [];
  for (let i = 0; i < photos.length; i++) {
    signal?.throwIfAborted();
    onProgress(`Decoding ${i + 1} of ${photos.length}…`);
    const blob = await getOriginal(db, photos[i]);
    if (!blob) throw new Error(`The original of ${photos[i].fileName} is missing.`);
    images.push((await decodeForDevelop(blob, photos[i].kind, size)).image);
  }
  return images;
}

/**
 * Adds a merged TIFF to the catalog as "<first photo's name><suffix>.tif", selects it and returns it.
 * Cancelled while importing, the new photo is deleted again and the abort error thrown.
 */
export async function addMergedPhoto(first: Photo, suffix: string, bytes: Uint8Array, signal?: AbortSignal): Promise<Photo> {
  const dot = first.fileName.lastIndexOf(".");
  const name = `${dot > 0 ? first.fileName.slice(0, dot) : first.fileName}${suffix}.tif`;
  const catalog = useCatalog.getState();
  const report = await catalog.importFiles([{ name, blob: new Blob([bytes as BlobPart], { type: "image/tiff" }) }], {
    folder: first.folder,
    skipDuplicates: false,
  });
  catalog.dismissImportReport();
  const merged = report.imported[0];
  if (!merged) throw new Error(report.failed[0]?.error ?? "The merged photo could not be added to the catalog.");
  if (signal?.aborted) {
    await useCatalog.getState().deletePermanently([merged.id]);
    signal.throwIfAborted();
  }
  useView.getState().select(merged.id, "replace");
  return merged;
}

/** Metadata of a merged photo, taken from the first source; scene-referred when all sources are RAW. */
export function mergedMetadata(photos: Photo[], developsAsRaw: (p: Photo) => boolean) {
  const first = photos[0];
  return { make: first.metadata.make, model: first.metadata.model, captureDate: first.metadata.captureDate, sceneReferred: photos.every(developsAsRaw) };
}
