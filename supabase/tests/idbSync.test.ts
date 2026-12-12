import "fake-indexeddb/auto";
import { beforeEach, expect, it } from "vitest";
import { openCatalog, type CatalogDb } from "@/modules/catalog/db";
import { addPhoto, getEdit, getValue, listPhotos, putEdit, restorePhotos, setValue, updatePhotos } from "@/modules/catalog/repository";
import type { Photo } from "@/modules/catalog/types";
import { createEditDocument } from "@/modules/develop/editDocument";
import { AccountMismatchError, switchAccount, sync, syncAs, type RemoteSide } from "@/modules/sync/engine";
import { idbLocal } from "@/modules/sync/idbLocal";
import { createTestDb, type TestDb } from "./db";
import { pgliteRemote } from "./pgliteRemote";

/** The sync engine with two devices whose catalogs are real IndexedDB databases (fake-indexeddb). */

let t: TestDb;
let cloud: RemoteSide;
let deviceA: CatalogDb;
let deviceB: CatalogDb;
let n = 0;

function photo(id: string): Photo {
  return {
    id,
    fileName: `${id}.jpg`,
    kind: "jpeg",
    mimeType: "image/jpeg",
    fileSize: 3,
    hash: "c".repeat(64),
    importedAt: 1,
    folder: "",
    metadata: {},
    width: 10,
    height: 10,
    rating: 0,
    flag: null,
    colorLabel: null,
    favorite: false,
    albumIds: [],
    // Undefined fields are kept by IndexedDB but not by JSON: they must not count as changes.
    stackId: undefined,
  };
}

beforeEach(async () => {
  t = await createTestDb();
  cloud = pgliteRemote(t, await t.createUser("owner@example.test"));
  deviceA = await openCatalog(`device-a-${++n}`);
  deviceB = await openCatalog(`device-b-${n}`);
});

it("syncs an IndexedDB catalog to another device and back", async () => {
  await addPhoto(deviceA, photo("p1"), new Blob([new Uint8Array([1, 2, 3])]), { thumbnail: new Blob(), preview: new Blob() });
  await putEdit(deviceA, createEditDocument("p1", false));
  await setValue(deviceA, "export.presets", [{ id: "e1" }]);
  await setValue(deviceA, "export.lastSettings", { quality: 90 }); // device state: not synced
  expect(await sync(idbLocal(deviceA), cloud)).toMatchObject({ uploaded: 3, errors: [] });
  expect(await sync(idbLocal(deviceB), cloud)).toMatchObject({ downloaded: 3, errors: [] });
  expect((await listPhotos(deviceB)).map((p) => p.id)).toEqual(["p1"]);
  expect((await getEdit(deviceB, "p1"))?.photoId).toBe("p1");
  expect(await getValue(deviceB, "export.presets")).toEqual([{ id: "e1" }]);
  expect(await getValue(deviceB, "export.lastSettings")).toBeUndefined();
  // Nothing changed: the next syncs are quiet on both devices (undefined fields do not count).
  for (const device of [deviceA, deviceB]) {
    expect(await sync(idbLocal(device), cloud)).toMatchObject({ uploaded: 0, downloaded: 0, merged: 0, deferred: 0 });
  }

  await updatePhotos(deviceB, ["p1"], () => ({ rating: 3 }));
  await sync(idbLocal(deviceB), cloud);
  await sync(idbLocal(deviceA), cloud);
  expect((await listPhotos(deviceA))[0].rating).toBe(3);
});

it("a photo deleted on another device goes to the trash here, out of sync until restored", async () => {
  await addPhoto(deviceA, photo("p1"), new Blob([new Uint8Array([1])]), { thumbnail: new Blob(), preview: new Blob() });
  await sync(idbLocal(deviceA), cloud);
  await sync(idbLocal(deviceB), cloud);
  // B has the photo record but not its file; A deletes it everywhere.
  await t.asService("delete from public.photos");
  expect(await sync(idbLocal(deviceA), cloud)).toMatchObject({ deletedHere: 1, errors: [] });
  const [trashed] = await listPhotos(deviceA);
  expect(trashed.deletedAt).toBeDefined();
  expect(trashed.cloudDeletedAt).toBeDefined();
  // Its file, previews and edit are still here; nothing is uploaded again.
  expect(await deviceA.count("originals")).toBe(1);
  expect(await deviceA.count("previews")).toBe(1);
  expect(await getEdit(deviceA, "p1")).toBeDefined();
  expect(await sync(idbLocal(deviceA), cloud)).toMatchObject({ uploaded: 0, deletedHere: 0, errors: [] });
  expect((await t.asService("select count(*)::int as n from public.photos")).rows).toEqual([{ n: 0 }]);
  // Restoring it syncs it again, with its edit.
  await restorePhotos(deviceA, ["p1"]);
  expect(await sync(idbLocal(deviceA), cloud)).toMatchObject({ uploaded: 2, errors: [] });
  expect((await sync(idbLocal(deviceB), cloud)).errors).toEqual([]);
  expect((await listPhotos(deviceB)).map((p) => p.id)).toEqual(["p1"]);
});

/** B has p1 with an edit (exposure 1.5), synced; then p1 is deleted in the cloud (with its edit). */
async function editedPhotoDeletedInCloud(): Promise<void> {
  await addPhoto(deviceA, photo("p1"), new Blob([new Uint8Array([1])]), { thumbnail: new Blob(), preview: new Blob() });
  const doc = createEditDocument("p1", false);
  doc.settings.light.exposure = 1.5;
  await putEdit(deviceA, doc);
  await sync(idbLocal(deviceA), cloud);
  await sync(idbLocal(deviceB), cloud);
  expect((await getEdit(deviceB, "p1"))?.settings.light.exposure).toBe(1.5);
  await t.asService("delete from public.photos");
}

it("keeps a photo's edit when the photo's deletion is not reached in the same sync (photos not listed)", async () => {
  await editedPhotoDeletedInCloud();
  const local = idbLocal(deviceB);
  const offlinePhotos: RemoteSide = {
    ...cloud,
    revisions: (kind) => (kind === "photos" ? Promise.reject(new Error("offline")) : cloud.revisions(kind)),
  };
  expect((await sync(local, offlinePhotos)).errors.map((e) => e.key)).toEqual(["*"]);
  expect((await getEdit(deviceB, "p1"))?.settings.light.exposure).toBe(1.5);
  // Next time the photo goes to the trash with its edit; restored, both are back in the cloud.
  expect(await sync(local, cloud)).toMatchObject({ deletedHere: 1, errors: [] });
  expect((await getEdit(deviceB, "p1"))?.settings.light.exposure).toBe(1.5);
  await restorePhotos(deviceB, ["p1"]);
  expect(await sync(local, cloud)).toMatchObject({ uploaded: 2, errors: [] });
  expect((await t.asService("select count(*)::int as n from public.edits")).rows).toEqual([{ n: 1 }]);
});

it("keeps a photo's edit when the photo changed here during the sync and comes back", async () => {
  await editedPhotoDeletedInCloud();
  const local = idbLocal(deviceB);
  const racing = {
    ...local,
    async replace(kind: Parameters<typeof local.replace>[0], key: string, expected: unknown, next: unknown) {
      // The user rates the photo just before the sync would move it to the trash.
      if (kind === "photos" && next === undefined) await updatePhotos(deviceB, [key], () => ({ rating: 4 }));
      return local.replace(kind, key, expected, next);
    },
  };
  expect(await sync(racing, cloud)).toMatchObject({ deletedHere: 0, errors: [] });
  expect((await getEdit(deviceB, "p1"))?.settings.light.exposure).toBe(1.5);
  // The changed photo beats the delete and goes back to the cloud, with its edit.
  expect(await sync(local, cloud)).toMatchObject({ uploaded: 2, errors: [] });
  const { rows } = await t.asService("select document from public.edits");
  expect((rows[0] as { document: { settings: { light: { exposure: number } } } }).document.settings.light.exposure).toBe(1.5);
});

it("a photo in this device's trash after a cloud delete leaves it when another device brings it back", async () => {
  await addPhoto(deviceA, photo("p1"), new Blob([new Uint8Array([1])]), { thumbnail: new Blob(), preview: new Blob() });
  await sync(idbLocal(deviceA), cloud);
  await sync(idbLocal(deviceB), cloud);
  await t.asService("delete from public.photos");
  await sync(idbLocal(deviceB), cloud);
  expect((await listPhotos(deviceB))[0].cloudDeletedAt).toBeDefined();
  // A changed the photo before it heard of the delete: its change wins and re-creates it.
  await updatePhotos(deviceA, ["p1"], () => ({ rating: 5 }));
  expect(await sync(idbLocal(deviceA), cloud)).toMatchObject({ uploaded: 1 });
  expect(await sync(idbLocal(deviceB), cloud)).toMatchObject({ downloaded: 1, deferred: 0, errors: [] });
  const [back] = await listPhotos(deviceB);
  expect(back.deletedAt).toBeUndefined();
  expect(back.cloudDeletedAt).toBeUndefined();
  expect(back.rating).toBe(5);
  expect(await sync(idbLocal(deviceB), cloud)).toMatchObject({ uploaded: 0, downloaded: 0, deferred: 0 });
});

it("keeps the edit of a photo another tab just moved to the trash", async () => {
  await editedPhotoDeletedInCloud();
  const local = idbLocal(deviceB);
  const edit = (await local.bases("edits")).get("p1")!.value;
  // This tab listed the edit; another tab's sync then moved the photo to the trash.
  await updatePhotos(deviceB, ["p1"], () => ({ deletedAt: 1, cloudDeletedAt: 1 }));
  expect(await local.replace("edits", "p1", edit, undefined)).toBe(false);
  expect((await getEdit(deviceB, "p1"))?.settings.light.exposure).toBe(1.5);
});

it("remembers the account the catalog syncs with; switching forgets the bases", async () => {
  const local = idbLocal(deviceA);
  expect(await local.account()).toBeNull();
  await addPhoto(deviceA, photo("p1"), new Blob([new Uint8Array([1])]), { thumbnail: new Blob(), preview: new Blob() });
  const owner = { id: "00000000-0000-4000-8000-000000000001", email: "owner@example.test" };
  await syncAs(local, cloud, owner, () => true);
  expect(await local.account()).toEqual(owner);
  expect((await local.bases("photos")).size).toBe(1);
  // Reopened (a reload): still tied to the account.
  expect(await idbLocal(deviceA).account()).toEqual(owner);
  await expect(syncAs(local, cloud, { id: "other", email: "other@example.test" }, () => true)).rejects.toThrow(AccountMismatchError);
  await switchAccount(local, { id: "other", email: "other@example.test" });
  expect(await local.account()).toEqual({ id: "other", email: "other@example.test" });
  expect((await local.bases("photos")).size).toBe(0);
  expect(await listPhotos(deviceA)).toHaveLength(1);
});
