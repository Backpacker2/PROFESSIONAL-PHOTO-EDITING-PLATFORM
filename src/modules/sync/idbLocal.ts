import { deepEqual } from "@/lib/deepEqual";
import type { CatalogDb, KeyValue } from "@/modules/catalog/db";
import type { Photo } from "@/modules/catalog/types";
import type { LocalSide, SyncAccount, SyncBase } from "./engine";
import { SYNCED_SETTING_KEYS, type SyncKind } from "./tables";

/**
 * This device's side of the sync: the local catalog in IndexedDB (modules/catalog/db.ts).
 * Each replace reads, compares and writes in one transaction, so it cannot overwrite an edit
 * that was saved in between. Values are compared and handed to the engine as JSON. Settings are
 * the synced keys of the key/value store. A photo deleted on another device is moved to the
 * trash here (see deletePhoto).
 */

type RecordStore = "photos" | "edits" | "albums" | "presets";

const STORES: Record<Exclude<SyncKind, "settings">, RecordStore> = {
  photos: "photos",
  edits: "edits",
  albums: "albums",
  presets: "presets",
};

/**
 * Records as JSON sees them (the cloud stores JSON): fields set to undefined are dropped, so a
 * record read back from the cloud compares equal to the one stored here.
 */
const json = (value: unknown): unknown => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

/** Key/value entry naming the account the sync bases belong to (device state, not synced). */
export const ACCOUNT_KEY = "sync.account";

const keyOf = (kind: SyncKind, value: unknown): string =>
  kind === "edits" ? (value as { photoId: string }).photoId : (value as { id: string }).id;

export function idbLocal(db: CatalogDb, settingKeys: readonly string[] = SYNCED_SETTING_KEYS): LocalSide {
  return {
    async list(kind) {
      if (kind === "settings") {
        const out = new Map<string, unknown>();
        for (const key of settingKeys) {
          const record = await db.get("kv", key);
          if (record) out.set(key, json(record.value));
        }
        return out;
      }
      const values = (await db.getAll(STORES[kind])) as unknown[];
      if (kind !== "photos" && kind !== "edits") return new Map(values.map((v) => [keyOf(kind, v), json(v)]));
      // Photos deleted in the cloud and kept in the trash here are out of sync, with their edits.
      const photos = kind === "photos" ? (values as Photo[]) : await db.getAll("photos");
      const detached = new Set(photos.filter((p) => p.cloudDeletedAt !== undefined).map((p) => p.id));
      return new Map(values.filter((v) => !detached.has(keyOf(kind, v))).map((v) => [keyOf(kind, v), json(v)]));
    },

    async replace(kind, key, expected, next) {
      if (kind === "settings") {
        if (!settingKeys.includes(key)) return false;
        const tx = db.transaction("kv", "readwrite");
        const current = await tx.store.get(key);
        if (!deepEqual(json(current?.value), expected)) {
          await tx.done;
          return false;
        }
        if (next === undefined) await tx.store.delete(key);
        else await tx.store.put({ key, value: next, updatedAt: Date.now() } satisfies KeyValue);
        await tx.done;
        return true;
      }
      if (kind === "photos" && next === undefined) return deletePhoto(db, key, expected);
      if (kind === "photos" && expected === undefined) return downloadPhoto(db, key, next as Photo);
      if (kind === "edits" && next === undefined) return deleteEdit(db, key, expected);
      const store = STORES[kind];
      if (next !== undefined && keyOf(kind, next) !== key) throw new Error(`A ${kind} record does not match its key ${key}.`);
      const tx = db.transaction(store, "readwrite");
      const current = await tx.store.get(key);
      if (!deepEqual(json(current), expected)) {
        await tx.done;
        return false;
      }
      if (next === undefined) await tx.store.delete(key);
      // The stores hold different record types; the engine passes the matching kind's records.
      else await tx.store.put(next as never);
      await tx.done;
      return true;
    },

    async bases(kind) {
      const rows = await db.getAllFromIndex("syncBases", "kind", kind);
      return new Map(rows.map((r) => [r.key, { revision: r.revision, value: r.value } satisfies SyncBase]));
    },

    async setBase(kind, key, base) {
      const id = `${kind}/${key}`;
      if (base) await db.put("syncBases", { id, kind, key, revision: base.revision, value: base.value });
      else await db.delete("syncBases", id);
    },

    async account() {
      return ((await db.get("kv", ACCOUNT_KEY))?.value as SyncAccount | undefined) ?? null;
    },

    async resetFor(account) {
      // One transaction: the bases never belong to one account while the catalog names another.
      const tx = db.transaction(["syncBases", "kv"], "readwrite");
      await tx.objectStore("syncBases").clear();
      await tx.objectStore("kv").put({ key: ACCOUNT_KEY, value: { id: account.id, email: account.email }, updatedAt: Date.now() } satisfies KeyValue);
      await tx.done;
    },
  };
}

/**
 * A photo new in the cloud. If this device still has it in the trash because it was deleted in
 * the cloud before, another device brought it back: it leaves the trash with the cloud's record.
 */
async function downloadPhoto(db: CatalogDb, id: string, next: Photo): Promise<boolean> {
  const tx = db.transaction("photos", "readwrite");
  const current = await tx.store.get(id);
  if (current && current.cloudDeletedAt === undefined) {
    await tx.done;
    return false;
  }
  await tx.store.put(next);
  await tx.done;
  return true;
}

/**
 * An edit deleted in the cloud. The cloud deletes a photo's edit with the photo, and a photo
 * deleted in the cloud stays here in the trash with its edit (its edits are not listed then).
 * So while the photo is here in any state (its deletion failed or was not reached in this sync,
 * the photo changed here and will come back, or another tab just moved it to the trash), the
 * edit is kept and its base is dropped: the next sync uploads it again with the photo, or hides
 * it with the photo in the trash. Never an edit whose photo is still here.
 */
async function deleteEdit(db: CatalogDb, photoId: string, expected: unknown): Promise<boolean> {
  const tx = db.transaction(["edits", "photos", "syncBases"], "readwrite");
  const [current, photo] = await Promise.all([tx.objectStore("edits").get(photoId), tx.objectStore("photos").get(photoId)]);
  if (!deepEqual(json(current), expected)) {
    await tx.done;
    return false;
  }
  if (photo) {
    await tx.objectStore("syncBases").delete(`edits/${photoId}`);
    await tx.done;
    return false;
  }
  await tx.objectStore("edits").delete(photoId);
  await tx.done;
  return true;
}

/**
 * A photo deleted on another device. Originals are not stored in the cloud yet, so the file on
 * this device may be the only copy: the photo is moved to this device's trash (with its edit
 * and previews) and left out of sync, instead of being deleted. Restoring it syncs it again;
 * emptying the trash deletes it. Only if it is still as expected.
 */
async function deletePhoto(db: CatalogDb, id: string, expected: unknown): Promise<boolean> {
  const tx = db.transaction("photos", "readwrite");
  const current = await tx.store.get(id);
  if (!current || !deepEqual(json(current), expected)) {
    await tx.done;
    return false;
  }
  const now = Date.now();
  await tx.store.put({ ...current, deletedAt: current.deletedAt ?? now, cloudDeletedAt: now });
  await tx.done;
  return true;
}
