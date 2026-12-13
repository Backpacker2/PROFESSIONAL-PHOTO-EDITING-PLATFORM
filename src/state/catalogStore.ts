"use client";

import { create } from "zustand";
import * as repo from "@/modules/catalog/repository";
import { developsAsRaw, type Album, type Photo } from "@/modules/catalog/types";
import { isEdited } from "@/modules/develop/editDocument";
import { importPhotos, type ImportFile, type ImportOptions, type ImportProgress, type ImportReport } from "@/modules/import/importPhotos";
import type { Preset } from "@/modules/presets/types";
import { getDb } from "./db";
import { loadOriginal } from "./originals";
import { forgetPreviews } from "./thumbnails";

/**
 * In-memory mirror of the catalog (IndexedDB is the source of truth).
 * Every mutation writes to IndexedDB first and then updates the mirror, so the UI never
 * shows a state that was not saved.
 */
interface CatalogState {
  status: "idle" | "loading" | "ready" | "error";
  error?: string;
  photos: Photo[];
  albums: Album[];
  presets: Preset[];
  /** Photos whose develop settings differ from their defaults (for "Edited" filters/badges). */
  editedIds: ReadonlySet<string>;
  importProgress: ImportProgress | null;
  lastImport: ImportReport | null;

  load(): Promise<void>;
  /** Reads the catalog again without a loading state (after a sync changed it). */
  reload(): Promise<void>;
  importFiles(files: ImportFile[], options: ImportOptions): Promise<ImportReport>;
  dismissImportReport(): void;
  update(ids: string[], patch: (photo: Photo) => Partial<Photo>): Promise<void>;
  trash(ids: string[]): Promise<void>;
  restore(ids: string[]): Promise<void>;
  deletePermanently(ids: string[]): Promise<void>;
  createVirtualCopy(id: string): Promise<Photo>;
  duplicate(id: string): Promise<Photo>;
  stack(ids: string[]): Promise<void>;
  unstack(ids: string[]): Promise<void>;
  saveAlbum(album: Album): Promise<void>;
  deleteAlbum(id: string): Promise<void>;
  addToAlbum(albumId: string, ids: string[]): Promise<void>;
  removeFromAlbum(albumId: string, ids: string[]): Promise<void>;
  savePreset(preset: Preset, originalFile?: { fileName: string; bytes: Uint8Array }): Promise<void>;
  deletePreset(id: string): Promise<void>;
  markEdited(id: string, edited: boolean): void;
}

function replaceById<T extends { id: string }>(list: T[], updated: T[]): T[] {
  const byId = new Map(updated.map((item) => [item.id, item]));
  return list.map((item) => byId.get(item.id) ?? item);
}

async function readCatalog(): Promise<Pick<CatalogState, "photos" | "albums" | "presets" | "editedIds">> {
  const db = await getDb();
  const [photos, albums, presets, edits] = await Promise.all([repo.listPhotos(db), repo.listAlbums(db), repo.listPresets(db), repo.listEdits(db)]);
  const asRaw = new Map(photos.map((p) => [p.id, developsAsRaw(p)]));
  const editedIds = new Set(edits.filter((doc) => isEdited(doc, asRaw.get(doc.photoId) === true)).map((doc) => doc.photoId));
  return { photos, albums, presets, editedIds };
}

export const useCatalog = create<CatalogState>((set, get) => ({
  status: "idle",
  photos: [],
  albums: [],
  presets: [],
  editedIds: new Set(),
  importProgress: null,
  lastImport: null,

  async load() {
    if (get().status === "loading") return;
    set({ status: "loading", error: undefined });
    try {
      set({ status: "ready", ...(await readCatalog()) });
    } catch (error) {
      set({ status: "error", error: (error as Error).message });
    }
  },

  async reload() {
    // A change made while the catalog is read (it updates the mirror itself) must not be undone
    // by an older read: read again until nothing changed meanwhile.
    for (let attempt = 0; attempt < 5; attempt++) {
      const before = get();
      const next = await readCatalog();
      const now = get();
      if (now.photos === before.photos && now.albums === before.albums && now.presets === before.presets && now.editedIds === before.editedIds) {
        set(next);
        return;
      }
    }
    set(await readCatalog());
  },

  async importFiles(files, options) {
    const db = await getDb();
    set({ importProgress: { done: 0, total: files.length, current: "" }, lastImport: null });
    try {
      const report = await importPhotos(db, files, options, (progress) => set({ importProgress: progress }));
      const edited = new Set(get().editedIds);
      for (const photo of report.imported) {
        const doc = await repo.getEdit(db, photo.id);
        if (doc && isEdited(doc, developsAsRaw(photo))) edited.add(photo.id);
      }
      set((s) => ({ photos: [...s.photos, ...report.imported], lastImport: report, editedIds: edited }));
      return report;
    } finally {
      set({ importProgress: null });
    }
  },

  dismissImportReport() {
    set({ lastImport: null });
  },

  async update(ids, patch) {
    const updated = await repo.updatePhotos(await getDb(), ids, patch);
    set((s) => ({ photos: replaceById(s.photos, updated) }));
  },

  async trash(ids) {
    const db = await getDb();
    await repo.trashPhotos(db, ids);
    const now = Date.now();
    const trashed = new Set(ids);
    set((s) => ({ photos: s.photos.map((p) => (trashed.has(p.id) ? { ...p, deletedAt: now } : p)) }));
  },

  async restore(ids) {
    await repo.restorePhotos(await getDb(), ids);
    const restored = new Set(ids);
    set((s) => ({ photos: s.photos.map((p) => (restored.has(p.id) ? { ...p, deletedAt: undefined } : p)) }));
  },

  async deletePermanently(ids) {
    await repo.deletePhotosPermanently(await getDb(), ids);
    ids.forEach(forgetPreviews);
    const deleted = new Set(ids);
    set((s) => ({ photos: s.photos.filter((p) => !deleted.has(p.id)) }));
  },

  async createVirtualCopy(id) {
    const copy = await repo.createVirtualCopy(await getDb(), id);
    set((s) => ({ photos: [...s.photos, copy] }));
    get().markEdited(copy.id, get().editedIds.has(id));
    return copy;
  },

  async duplicate(id) {
    // A photo synced from another device may have its original in the cloud only.
    const source = get().photos.find((p) => p.id === id);
    if (source) await loadOriginal(source);
    const copy = await repo.duplicatePhoto(await getDb(), id);
    set((s) => ({ photos: [...s.photos, copy] }));
    get().markEdited(copy.id, get().editedIds.has(id));
    return copy;
  },

  async stack(ids) {
    const db = await getDb();
    await repo.stackPhotos(db, ids);
    set({ photos: await repo.listPhotos(db) });
  },

  async unstack(ids) {
    const db = await getDb();
    await repo.unstackPhotos(db, ids);
    set({ photos: await repo.listPhotos(db) });
  },

  async saveAlbum(album) {
    await repo.saveAlbum(await getDb(), album);
    set((s) => ({ albums: s.albums.some((a) => a.id === album.id) ? replaceById(s.albums, [album]) : [...s.albums, album] }));
  },

  async deleteAlbum(id) {
    const db = await getDb();
    await repo.deleteAlbum(db, id);
    set({ albums: await repo.listAlbums(db), photos: await repo.listPhotos(db) });
  },

  async addToAlbum(albumId, ids) {
    const db = await getDb();
    await repo.addToAlbum(db, albumId, ids);
    set({ photos: await repo.listPhotos(db) });
  },

  async removeFromAlbum(albumId, ids) {
    const db = await getDb();
    await repo.removeFromAlbum(db, albumId, ids);
    set({ photos: await repo.listPhotos(db) });
  },

  async savePreset(preset, originalFile) {
    const db = await getDb();
    await repo.savePreset(db, preset, originalFile);
    set({ presets: await repo.listPresets(db) });
  },

  markEdited(id, edited) {
    const current = get().editedIds;
    if (current.has(id) === edited) return;
    const next = new Set(current);
    if (edited) next.add(id);
    else next.delete(id);
    set({ editedIds: next });
  },

  async deletePreset(id) {
    const db = await getDb();
    await repo.deletePreset(db, id);
    set((s) => ({ presets: s.presets.filter((p) => p.id !== id) }));
  },
}));
