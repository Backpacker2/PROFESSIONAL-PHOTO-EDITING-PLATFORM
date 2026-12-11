"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { getPreviews, putPreviews } from "@/modules/catalog/repository";
import { THUMBNAIL_SIZE, PREVIEW_SIZE } from "@/modules/import/decode";
import { getDb } from "./db";

/**
 * Object-URL cache for thumbnails and previews, with a version per photo so that grids and
 * filmstrips reload an image as soon as its previews are regenerated after an edit.
 */

type Size = "thumbnail" | "preview";

const cache = new Map<string, Promise<string | null>>();
const versions = new Map<string, number>();
const listeners = new Set<() => void>();

function key(photoId: string, size: Size): string {
  return `${size}:${photoId}`;
}

export function getPreviewUrl(photoId: string, size: Size): Promise<string | null> {
  const k = key(photoId, size);
  let entry = cache.get(k);
  if (!entry) {
    entry = getDb()
      .then((db) => getPreviews(db, photoId))
      .then((previews) => (previews ? URL.createObjectURL(previews[size]) : null))
      .catch(() => null);
    cache.set(k, entry);
  }
  return entry;
}

/** Drops cached URLs for a photo and notifies every component showing it. */
export function forgetPreviews(photoId: string): void {
  for (const size of ["thumbnail", "preview"] as const) {
    const k = key(photoId, size);
    const entry = cache.get(k);
    cache.delete(k);
    // Revoke a little later: an <img> may still be decoding the old URL.
    void entry?.then((url) => url && setTimeout(() => URL.revokeObjectURL(url), 5000));
  }
  versions.set(photoId, (versions.get(photoId) ?? 0) + 1);
  listeners.forEach((l) => l());
}

function usePreviewVersion(photoId: string | null | undefined): number {
  return useSyncExternalStore(
    (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    () => (photoId ? (versions.get(photoId) ?? 0) : 0),
    () => 0,
  );
}

/** React hook: the object URL of a photo's thumbnail or preview, or null while loading. */
export function usePreviewUrl(photoId: string | null | undefined, size: Size = "thumbnail"): string | null {
  const version = usePreviewVersion(photoId);
  const [loaded, setLoaded] = useState<{ id: string; version: number; url: string | null } | null>(null);
  useEffect(() => {
    if (!photoId) return;
    let alive = true;
    void getPreviewUrl(photoId, size).then((url) => {
      if (alive) setLoaded({ id: photoId, version, url });
    });
    return () => {
      alive = false;
    };
  }, [photoId, size, version]);
  // Keep showing the previous image of the same photo while the new one loads (no flicker).
  return loaded && loaded.id === photoId ? loaded.url : null;
}

async function encodeJpeg(source: CanvasImageSource, width: number, height: number, maxSize: number): Promise<Blob> {
  const scale = Math.min(1, maxSize / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D is not available.");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, w, h);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("JPEG encoding failed."))), "image/jpeg", 0.88));
}

/** Stores new thumbnail + preview JPEGs rendered from an edited image (sRGB RGBA pixels). */
export async function savePreviewsFromPixels(photoId: string, pixels: { data: Uint8ClampedArray; width: number; height: number }): Promise<void> {
  const canvas = document.createElement("canvas");
  canvas.width = pixels.width;
  canvas.height = pixels.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.putImageData(new ImageData(new Uint8ClampedArray(pixels.data), pixels.width, pixels.height), 0, 0);
  const [thumbnail, preview] = await Promise.all([
    encodeJpeg(canvas, pixels.width, pixels.height, THUMBNAIL_SIZE),
    encodeJpeg(canvas, pixels.width, pixels.height, PREVIEW_SIZE),
  ]);
  await putPreviews(await getDb(), { photoId, thumbnail, preview });
  forgetPreviews(photoId);
}
