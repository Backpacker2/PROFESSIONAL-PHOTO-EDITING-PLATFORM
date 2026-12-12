import type { CatalogDb } from "@/modules/catalog/db";
import { originalIdOf } from "@/modules/catalog/repository";
import type { Photo } from "@/modules/catalog/types";
import type { OriginalsLocal } from "./originals";

/** This device's originals for the upload (see originals.ts), from the IndexedDB catalog. */
export function idbOriginals(db: CatalogDb): OriginalsLocal {
  return {
    async list() {
      const [photos, files] = await Promise.all([db.getAll("photos"), db.getAll("originals")]);
      const sizeOf = new Map(files.map((f) => [f.id, f.blob.size]));
      return photos
        .filter((p) => p.virtualCopyOf === undefined && p.cloudDeletedAt === undefined && sizeOf.has(p.id))
        .map((p) => ({ photoId: p.id, size: sizeOf.get(p.id)! }));
    },

    async read(photoId) {
      const [photo, file] = await Promise.all([db.get("photos", photoId), db.get("originals", photoId)]);
      if (!photo || !file) return null;
      return { blob: file.blob, type: photo.mimeType || "application/octet-stream" };
    },
  };
}

/**
 * Stores an original downloaded for `photo` (for a virtual copy, its master's), unless the photo
 * is gone or the original arrived meanwhile. Returns the stored original.
 */
export async function storeDownloadedOriginal(db: CatalogDb, photo: Photo, blob: Blob): Promise<Blob | null> {
  const id = originalIdOf(photo);
  const tx = db.transaction(["photos", "originals"], "readwrite");
  const [master, existing] = await Promise.all([tx.objectStore("photos").get(id), tx.objectStore("originals").get(id)]);
  if (existing) {
    await tx.done;
    return existing.blob;
  }
  if (!master) {
    await tx.done;
    return null;
  }
  await tx.objectStore("originals").put({ id, fileName: master.fileName, blob });
  await tx.done;
  return blob;
}
