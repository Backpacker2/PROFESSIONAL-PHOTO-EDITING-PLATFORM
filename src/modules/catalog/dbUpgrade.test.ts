import "fake-indexeddb/auto";
import { openDB } from "idb";
import { expect, it } from "vitest";
import { openCatalog } from "./db";

it("upgrades a version 1 catalog without losing its records", async () => {
  const name = "upgrade-test";
  const v1 = await openDB(name, 1, {
    upgrade(db) {
      db.createObjectStore("photos", { keyPath: "id" }).createIndex("hash", "hash");
      for (const store of ["originals", "albums", "presets", "presetFiles"]) db.createObjectStore(store, { keyPath: "id" });
      db.createObjectStore("previews", { keyPath: "photoId" });
      db.createObjectStore("edits", { keyPath: "photoId" });
      db.createObjectStore("kv", { keyPath: "key" });
    },
  });
  await v1.put("photos", { id: "p1", hash: "h" });
  await v1.put("kv", { key: "export.presets", value: [1], updatedAt: 1 });
  v1.close();
  const db = await openCatalog(name);
  expect(await db.get("photos", "p1")).toEqual({ id: "p1", hash: "h" });
  expect((await db.get("kv", "export.presets"))?.value).toEqual([1]);
  await db.put("syncBases", { id: "photos/p1", kind: "photos", key: "p1", revision: 1, value: {} });
  expect(await db.getAllFromIndex("syncBases", "kind", "photos")).toHaveLength(1);
});
