import { createId } from "@/lib/id";
import { createEditDocument, migrateEditDocument, type EditDocument } from "@/modules/develop/editDocument";
import type { Preset } from "@/modules/presets/types";
import type { CatalogDb, KeyValue, StoredPreviews } from "./db";
import { developsAsRaw, type Album, type Photo } from "./types";

/**
 * Catalog operations. All functions take the database handle explicitly so they are easy
 * to test against a fresh database.
 */

export async function listPhotos(db: CatalogDb): Promise<Photo[]> {
  return db.getAll("photos");
}

export async function getPhoto(db: CatalogDb, id: string): Promise<Photo | undefined> {
  return db.get("photos", id);
}

export async function findByHash(db: CatalogDb, hash: string): Promise<Photo[]> {
  return db.getAllFromIndex("photos", "hash", hash);
}

/** Stores a newly imported photo with its original file and previews in one transaction. */
export async function addPhoto(
  db: CatalogDb,
  photo: Photo,
  original: Blob,
  previews: Omit<StoredPreviews, "photoId">,
): Promise<void> {
  const tx = db.transaction(["photos", "originals", "previews", "edits"], "readwrite");
  await Promise.all([
    tx.objectStore("photos").put(photo),
    tx.objectStore("originals").put({ id: photo.id, fileName: photo.fileName, blob: original }),
    tx.objectStore("previews").put({ photoId: photo.id, ...previews }),
    tx.objectStore("edits").put(createEditDocument(photo.id, developsAsRaw(photo))),
    tx.done,
  ]);
}

export async function updatePhotos(db: CatalogDb, ids: string[], patch: (photo: Photo) => Partial<Photo>): Promise<Photo[]> {
  const tx = db.transaction("photos", "readwrite");
  const updated: Photo[] = [];
  for (const id of ids) {
    const photo = await tx.store.get(id);
    if (!photo) continue;
    const next = { ...photo, ...patch(photo) };
    await tx.store.put(next);
    updated.push(next);
  }
  await tx.done;
  return updated;
}

/** The id whose original file a photo uses (virtual copies share their master's file). */
export function originalIdOf(photo: Photo): string {
  return photo.virtualCopyOf ?? photo.id;
}

export async function getOriginal(db: CatalogDb, photo: Photo): Promise<Blob | undefined> {
  return (await db.get("originals", originalIdOf(photo)))?.blob;
}

export async function getPreviews(db: CatalogDb, photoId: string): Promise<StoredPreviews | undefined> {
  return db.get("previews", photoId);
}

export async function putPreviews(db: CatalogDb, previews: StoredPreviews): Promise<void> {
  await db.put("previews", previews);
}

export async function getEdit(db: CatalogDb, photoId: string): Promise<EditDocument | undefined> {
  const doc = await db.get("edits", photoId);
  return doc ? migrateEditDocument(doc) : undefined;
}

export async function putEdit(db: CatalogDb, doc: EditDocument): Promise<void> {
  await db.put("edits", doc);
}

export async function listEdits(db: CatalogDb): Promise<EditDocument[]> {
  return (await db.getAll("edits")).map(migrateEditDocument);
}

/** Moves photos to the trash (recoverable). */
export async function trashPhotos(db: CatalogDb, ids: string[]): Promise<void> {
  const now = Date.now();
  await updatePhotos(db, ids, () => ({ deletedAt: now }));
}

export async function restorePhotos(db: CatalogDb, ids: string[]): Promise<void> {
  // A photo deleted in the cloud from another device is synced again (uploaded) once restored.
  await updatePhotos(db, ids, () => ({ deletedAt: undefined, cloudDeletedAt: undefined }));
}

/**
 * Permanently deletes photos. An original is only removed when no virtual copy still uses it.
 */
export async function deletePhotosPermanently(db: CatalogDb, ids: string[]): Promise<void> {
  const removing = new Set(ids);
  const tx = db.transaction(["photos", "originals", "previews", "edits"], "readwrite");
  // Read inside the same transaction, so a virtual copy created concurrently is seen.
  const all = await tx.objectStore("photos").getAll();
  for (const id of ids) {
    const photo = all.find((p) => p.id === id);
    if (!photo) continue;
    await tx.objectStore("photos").delete(id);
    await tx.objectStore("previews").delete(id);
    await tx.objectStore("edits").delete(id);
    const fileId = originalIdOf(photo);
    const stillUsed = all.some((p) => !removing.has(p.id) && originalIdOf(p) === fileId);
    if (!stillUsed) await tx.objectStore("originals").delete(fileId);
  }
  await tx.done;
}

/** Creates a virtual copy: a new catalog entry that shares the original but has its own edit. */
export async function createVirtualCopy(db: CatalogDb, photoId: string): Promise<Photo> {
  // One transaction for reads and writes: a concurrent permanent delete either sees the copy
  // (and keeps the shared original) or runs first (and this call fails cleanly).
  const tx = db.transaction(["photos", "edits", "previews"], "readwrite");
  const photos = tx.objectStore("photos");
  const source = await photos.get(photoId);
  if (!source) {
    tx.abort();
    await tx.done.catch(() => undefined);
    throw new Error("Photo not found.");
  }
  const masterId = originalIdOf(source);
  const siblings = (await photos.getAll()).filter((p) => p.virtualCopyOf === masterId);
  const copy: Photo = {
    ...source,
    id: createId(),
    virtualCopyOf: masterId,
    copyName: `Copy ${siblings.length + 1}`,
    importedAt: Date.now(),
    stackId: undefined,
    stackTop: undefined,
    deletedAt: undefined,
  };
  const edit = await tx.objectStore("edits").get(photoId);
  const previews = await tx.objectStore("previews").get(photoId);
  await photos.put(copy);
  const doc = edit ? { ...structuredClone(edit), photoId: copy.id } : createEditDocument(copy.id, developsAsRaw(copy));
  await tx.objectStore("edits").put(doc);
  if (previews) await tx.objectStore("previews").put({ ...previews, photoId: copy.id });
  await tx.done;
  return copy;
}

/** Duplicates a photo as an independent catalog entry (new id, same original bytes). */
export async function duplicatePhoto(db: CatalogDb, photoId: string): Promise<Photo> {
  const source = await getPhoto(db, photoId);
  if (!source) throw new Error("Photo not found.");
  const original = await getOriginal(db, source);
  const previews = await getPreviews(db, photoId);
  const edit = await getEdit(db, photoId);
  if (!original || !previews) throw new Error("The original file or previews are missing.");
  const dot = source.fileName.lastIndexOf(".");
  const fileName = dot > 0 ? `${source.fileName.slice(0, dot)}-copy${source.fileName.slice(dot)}` : `${source.fileName}-copy`;
  const copy: Photo = {
    ...source,
    id: createId(),
    fileName,
    virtualCopyOf: undefined,
    copyName: undefined,
    importedAt: Date.now(),
    deletedAt: undefined,
    stackId: undefined,
    stackTop: undefined,
  };
  await addPhoto(db, copy, original, { thumbnail: previews.thumbnail, preview: previews.preview });
  if (edit) await putEdit(db, { ...structuredClone(edit), photoId: copy.id });
  return copy;
}

/** Groups photos into a stack; the first id becomes the cover. */
export async function stackPhotos(db: CatalogDb, ids: string[]): Promise<string> {
  const stackId = createId();
  await updatePhotos(db, ids, (p) => ({ stackId, stackTop: p.id === ids[0] }));
  return stackId;
}

export async function unstackPhotos(db: CatalogDb, ids: string[]): Promise<void> {
  await updatePhotos(db, ids, () => ({ stackId: undefined, stackTop: undefined }));
}

// Albums & collections --------------------------------------------------------------------

export async function listAlbums(db: CatalogDb): Promise<Album[]> {
  return db.getAll("albums");
}

export async function saveAlbum(db: CatalogDb, album: Album): Promise<void> {
  await db.put("albums", album);
}

export async function deleteAlbum(db: CatalogDb, albumId: string): Promise<void> {
  const members = (await listPhotos(db)).filter((p) => p.albumIds.includes(albumId)).map((p) => p.id);
  await updatePhotos(db, members, (p) => ({ albumIds: p.albumIds.filter((a) => a !== albumId) }));
  await db.delete("albums", albumId);
}

export async function addToAlbum(db: CatalogDb, albumId: string, ids: string[]): Promise<void> {
  await updatePhotos(db, ids, (p) => ({ albumIds: p.albumIds.includes(albumId) ? p.albumIds : [...p.albumIds, albumId] }));
}

export async function removeFromAlbum(db: CatalogDb, albumId: string, ids: string[]): Promise<void> {
  await updatePhotos(db, ids, (p) => ({ albumIds: p.albumIds.filter((a) => a !== albumId) }));
}

// Presets -----------------------------------------------------------------------------------

export async function listPresets(db: CatalogDb): Promise<Preset[]> {
  return db.getAll("presets");
}

export async function savePreset(db: CatalogDb, preset: Preset, originalFile?: { fileName: string; bytes: Uint8Array }): Promise<void> {
  const tx = db.transaction(["presets", "presetFiles"], "readwrite");
  const previous = await tx.objectStore("presets").get(preset.id);
  const previousFileId = previous?.source?.originalFileId;
  let stored = preset;
  if (!originalFile && previousFileId && preset.source && !preset.source.originalFileId) {
    // Saving an edited copy of the preset must not lose the link to its original file.
    stored = { ...preset, source: { ...preset.source, originalFileId: previousFileId } };
  }
  if (originalFile) {
    // Replacing the original file: remove the previous one so it is not orphaned.
    if (previousFileId) await tx.objectStore("presetFiles").delete(previousFileId);
    const fileId = createId();
    const blob = new Blob([originalFile.bytes as BlobPart]);
    await tx.objectStore("presetFiles").put({ id: fileId, fileName: originalFile.fileName, blob });
    // A preset without source info still records where its original file is kept.
    const source = preset.source ?? { format: "pep" as const, fileName: originalFile.fileName };
    stored = { ...preset, source: { ...source, originalFileId: fileId } };
  }
  await tx.objectStore("presets").put(stored);
  await tx.done;
}

export async function deletePreset(db: CatalogDb, id: string): Promise<void> {
  const preset = await db.get("presets", id);
  const tx = db.transaction(["presets", "presetFiles"], "readwrite");
  await tx.objectStore("presets").delete(id);
  if (preset?.source?.originalFileId) await tx.objectStore("presetFiles").delete(preset.source.originalFileId);
  await tx.done;
}

export async function getPresetFile(db: CatalogDb, fileId: string) {
  return db.get("presetFiles", fileId);
}

// Key/value ---------------------------------------------------------------------------------

export async function getValue<T>(db: CatalogDb, key: string): Promise<T | undefined> {
  return (await db.get("kv", key))?.value as T | undefined;
}

export async function setValue(db: CatalogDb, key: string, value: unknown): Promise<void> {
  const record: KeyValue = { key, value, updatedAt: Date.now() };
  await db.put("kv", record);
}

/**
 * Reads, changes and writes one value in a single transaction, so a change made meanwhile
 * (by a sync or another tab) is built on instead of overwritten. Lists that sync, such as
 * user presets, must be changed this way: writing back a list read earlier would drop what
 * the sync added and then delete it everywhere at the next sync. Returns the written value.
 */
export async function updateValue<T>(db: CatalogDb, key: string, change: (current: T | undefined) => T): Promise<T> {
  const tx = db.transaction("kv", "readwrite");
  const current = (await tx.store.get(key))?.value as T | undefined;
  const value = change(current);
  const record: KeyValue = { key, value, updatedAt: Date.now() };
  await tx.store.put(record);
  await tx.done;
  return value;
}
