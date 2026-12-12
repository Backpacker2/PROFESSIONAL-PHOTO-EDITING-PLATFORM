import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type { EditDocument } from "@/modules/develop/editDocument";
import type { Preset } from "@/modules/presets/types";
import type { Album, Photo } from "./types";

/**
 * Local catalog stored in IndexedDB. This is the offline source of truth; cloud sync
 * (modules/sync) mirrors it to the user's account when signed in.
 *
 * Originals are stored unchanged as Blobs and are never rewritten.
 */

export interface StoredPreviews {
  photoId: string;
  /** Small JPEG for grids/filmstrip (long side ≈ 360 px). */
  thumbnail: Blob;
  /** Larger JPEG for fast loupe display before the full image is decoded (long side ≈ 1600 px). */
  preview: Blob;
  /**
   * `updatedAt` of the edit document these previews were rendered from. Absent for previews
   * made at import, which show the unedited original.
   */
  renderedFrom?: number;
}

export interface StoredFile {
  id: string;
  fileName: string;
  blob: Blob;
}

/** Generic key/value records (workspaces, workflows, shortcuts, user preferences). */
export interface KeyValue {
  key: string;
  value: unknown;
  updatedAt: number;
}

/** What this device and the cloud last agreed on for one synced record (modules/sync). */
export interface StoredSyncBase {
  /** `<kind>/<key>` */
  id: string;
  kind: string;
  key: string;
  revision: number;
  value: unknown;
}

interface CatalogSchema extends DBSchema {
  photos: { key: string; value: Photo; indexes: { hash: string; importedAt: number; folder: string } };
  originals: { key: string; value: StoredFile };
  previews: { key: string; value: StoredPreviews };
  edits: { key: string; value: EditDocument };
  albums: { key: string; value: Album };
  presets: { key: string; value: Preset };
  presetFiles: { key: string; value: StoredFile };
  kv: { key: string; value: KeyValue };
  syncBases: { key: string; value: StoredSyncBase; indexes: { kind: string } };
}

export const DB_NAME = "photo-editing-platform";
export const DB_VERSION = 2;

export type CatalogDb = IDBPDatabase<CatalogSchema>;

let dbPromise: Promise<CatalogDb> | null = null;

export function openCatalog(name = DB_NAME): Promise<CatalogDb> {
  if (name === DB_NAME && dbPromise) return dbPromise;
  const promise = openDB<CatalogSchema>(name, DB_VERSION, {
    upgrade(db, oldVersion) {
      if (oldVersion < 1) {
        const photos = db.createObjectStore("photos", { keyPath: "id" });
        photos.createIndex("hash", "hash");
        photos.createIndex("importedAt", "importedAt");
        photos.createIndex("folder", "folder");
        db.createObjectStore("originals", { keyPath: "id" });
        db.createObjectStore("previews", { keyPath: "photoId" });
        db.createObjectStore("edits", { keyPath: "photoId" });
        db.createObjectStore("albums", { keyPath: "id" });
        db.createObjectStore("presets", { keyPath: "id" });
        db.createObjectStore("presetFiles", { keyPath: "id" });
        db.createObjectStore("kv", { keyPath: "key" });
      }
      if (oldVersion < 2) {
        db.createObjectStore("syncBases", { keyPath: "id" }).createIndex("kind", "kind");
      }
    },
    // A newer version of the app opened in another tab needs to upgrade the database: this
    // (older) tab lets go of it instead of blocking that tab. Reloading this tab gets the new
    // version.
    blocking(_current, _blocked, event) {
      (event.target as IDBDatabase).close();
    },
  });
  if (name === DB_NAME) {
    dbPromise = promise;
    // A failed open (e.g. storage blocked) must not be cached forever.
    promise.catch(() => {
      if (dbPromise === promise) dbPromise = null;
    });
  }
  return promise;
}

/** Resets the cached connection (tests). */
export function resetCatalogConnection(): void {
  dbPromise = null;
}
