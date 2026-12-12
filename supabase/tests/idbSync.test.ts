import "fake-indexeddb/auto";
import { beforeEach, expect, it } from "vitest";
import { openCatalog, type CatalogDb } from "@/modules/catalog/db";
import { addPhoto, getEdit, getValue, listPhotos, putEdit, restorePhotos, setValue, updatePhotos } from "@/modules/catalog/repository";
import type { Photo } from "@/modules/catalog/types";
import { createEditDocument } from "@/modules/develop/editDocument";
import { sync, type RemoteSide } from "@/modules/sync/engine";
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
