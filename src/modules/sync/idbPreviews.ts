import type { CatalogDb } from "@/modules/catalog/db";
import { developsAsRaw } from "@/modules/catalog/types";
import { isEdited, migrateEditDocument } from "@/modules/develop/editDocument";
import type { LocalPreview, PreviewsLocal } from "./previews";

/**
 * This device's previews for the preview transfer (see previews.ts), from the IndexedDB
 * catalog. A preview's `renderedFrom` is the `updatedAt` of the edit it shows (absent: the
 * unedited photo, as imported), which is the version the cloud keeps.
 */
export function idbPreviews(db: CatalogDb, onStored?: (photoId: string) => void): PreviewsLocal {
  return {
    async list() {
      const [photos, previews, docs] = await Promise.all([db.getAll("photos"), db.getAll("previews"), db.getAll("edits")]);
      const previewOf = new Map(previews.map((p) => [p.photoId, p]));
      const editOf = new Map(docs.map((d) => [d.photoId, migrateEditDocument(d)]));
      const out: LocalPreview[] = [];
      for (const photo of photos) {
        if (photo.cloudDeletedAt !== undefined) continue; // out of sync (see idbLocal)
        const stored = previewOf.get(photo.id);
        const doc = editOf.get(photo.id);
        const edited = doc ? isEdited(doc, developsAsRaw(photo)) : false;
        // Like previewsAreStale (state/thumbnails.ts): rendered from this edit, or unedited.
        const shows = (version: number) => (version === 0 ? !edited : version === doc?.updatedAt);
        const version = stored ? (stored.renderedFrom ?? 0) : null;
        const current = stored ? (stored.renderedFrom === undefined ? !edited : stored.renderedFrom === doc?.updatedAt) : false;
        out.push({ photoId: photo.id, version, current, shows });
      }
      return out;
    },

    async read(photoId) {
      const stored = await db.get("previews", photoId);
      return stored ? { thumbnail: stored.thumbnail, preview: stored.preview } : null;
    },

    async write(photoId, files, version, expected) {
      const tx = db.transaction(["previews", "photos"], "readwrite");
      const [current, photo] = await Promise.all([tx.objectStore("previews").get(photoId), tx.objectStore("photos").get(photoId)]);
      const now = current ? (current.renderedFrom ?? 0) : null;
      if (!photo || now !== expected) {
        await tx.done;
        return false;
      }
      await tx.objectStore("previews").put({ photoId, ...files, renderedFrom: version === 0 ? undefined : version });
      await tx.done;
      onStored?.(photoId);
      return true;
    },
  };
}
