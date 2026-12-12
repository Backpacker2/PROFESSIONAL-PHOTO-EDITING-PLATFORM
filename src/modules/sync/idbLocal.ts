import { deepEqual } from "@/lib/deepEqual";
import type { CatalogDb, KeyValue } from "@/modules/catalog/db";
import type { LocalSide, SyncBase } from "./engine";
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
      // Photos deleted in the cloud and kept in the trash here are out of sync, with their edits.
      const detached = new Set((await db.getAll("photos")).filter((p) => p.cloudDeletedAt !== undefined).map((p) => p.id));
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
  };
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
