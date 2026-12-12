import { beforeEach, describe, expect, it } from "vitest";
import { addSnapshot, commitEdit, createEditDocument, type EditDocument } from "@/modules/develop/editDocument";
import { cloneSettings } from "@/modules/develop/settings";
import { AccountMismatchError, switchAccount, sync, syncAs, type RemoteSide } from "@/modules/sync/engine";
import { CONFLICT_SNAPSHOT_NAME } from "@/modules/sync/merge";
import { MemoryLocal } from "@/modules/sync/memoryLocal";
import type { Photo } from "@/modules/catalog/types";
import { createTestDb, type TestDb } from "./db";
import { pgliteRemote } from "./pgliteRemote";

/**
 * The sync engine with two devices of one account against the real cloud schema (PGlite):
 * uploads, downloads, merges, deletes, conflicts, plan limits and edits made during a sync.
 */

let t: TestDb;
let uid: string;
let cloud: RemoteSide;
let a: MemoryLocal;
let b: MemoryLocal;
let ids = 0;
const options = { now: () => 1_000, newId: () => `id-${++ids}` };

function photo(id: string, patch: Partial<Photo> = {}): Photo {
  return {
    id,
    fileName: `${id}.jpg`,
    kind: "jpeg",
    mimeType: "image/jpeg",
    fileSize: 1000,
    hash: "b".repeat(64),
    importedAt: 1,
    folder: "",
    metadata: { keywords: [] },
    width: 10,
    height: 10,
    rating: 0,
    flag: null,
    colorLabel: null,
    favorite: false,
    albumIds: [],
    ...patch,
  };
}

function edited(doc: EditDocument, exposure: number): EditDocument {
  const s = cloneSettings(doc.settings);
  s.light.exposure = exposure;
  return commitEdit(doc, s, "Exposure");
}

const quiet = { uploaded: 0, downloaded: 0, deletedHere: 0, deletedThere: 0, merged: 0, conflicts: [], errors: [], deferred: 0 };

beforeEach(async () => {
  t = await createTestDb();
  uid = await t.createUser("owner@example.test");
  cloud = pgliteRemote(t, uid);
  a = new MemoryLocal();
  b = new MemoryLocal();
});

describe("sync between two devices", () => {
  it("uploads a catalog and downloads it on another device; a second sync changes nothing", async () => {
    a.set("photos", "p1", photo("p1"));
    a.set("edits", "p1", edited(createEditDocument("p1", false), 1));
    a.set("albums", "al1", { id: "al1", name: "Trip", kind: "album", createdAt: 1 });
    a.set("presets", "pr1", { id: "pr1", name: "Warm" });
    a.set("settings", "export.presets", [{ id: "e1" }]);
    expect(await sync(a, cloud, options)).toMatchObject({ uploaded: 5, errors: [] });
    expect(await sync(b, cloud, options)).toMatchObject({ downloaded: 5, errors: [] });
    for (const kind of ["photos", "edits", "albums", "presets", "settings"] as const) {
      expect(await b.list(kind)).toEqual(await a.list(kind));
    }
    expect(await sync(a, cloud, options)).toEqual(quiet);
    expect(await sync(b, cloud, options)).toEqual(quiet);
  });

  it("brings changes made on one device to the other", async () => {
    a.set("photos", "p1", photo("p1"));
    await sync(a, cloud, options);
    await sync(b, cloud, options);
    b.set("photos", "p1", photo("p1", { rating: 5 }));
    expect(await sync(b, cloud, options)).toMatchObject({ uploaded: 1 });
    expect(await sync(a, cloud, options)).toMatchObject({ downloaded: 1 });
    expect((a.get("photos", "p1") as Photo).rating).toBe(5);
    // Both now agree: nothing more to do.
    expect(await sync(a, cloud, options)).toEqual(quiet);
    expect(await sync(b, cloud, options)).toEqual(quiet);
  });

  it("merges changes to different fields made on both devices", async () => {
    a.set("photos", "p1", photo("p1", { metadata: { keywords: ["sea"] } }));
    await sync(a, cloud, options);
    await sync(b, cloud, options);
    a.set("photos", "p1", photo("p1", { rating: 4, metadata: { keywords: ["sea", "beach"] } }));
    b.set("photos", "p1", photo("p1", { flag: "pick", metadata: { keywords: ["sea", "sunset"] } }));
    await sync(a, cloud, options);
    expect(await sync(b, cloud, options)).toMatchObject({ merged: 1, conflicts: [] });
    await sync(a, cloud, options);
    const merged = photo("p1", { rating: 4, flag: "pick", metadata: { keywords: ["sea", "beach", "sunset"] } });
    expect(a.get("photos", "p1")).toEqual(merged);
    expect(b.get("photos", "p1")).toEqual(merged);
  });

  it("keeps the first sync's value when both devices changed the same field, and reports it", async () => {
    a.set("photos", "p1", photo("p1"));
    await sync(a, cloud, options);
    await sync(b, cloud, options);
    a.set("photos", "p1", photo("p1", { rating: 2 }));
    b.set("photos", "p1", photo("p1", { rating: 5 }));
    await sync(a, cloud, options);
    expect((await sync(b, cloud, options)).conflicts).toEqual([{ kind: "photos", key: "p1" }]);
    expect((b.get("photos", "p1") as Photo).rating).toBe(2);
  });

  it("keeps both edits when a photo was edited on both devices (one as a snapshot)", async () => {
    const doc = createEditDocument("p1", false);
    a.set("photos", "p1", photo("p1"));
    a.set("edits", "p1", doc);
    await sync(a, cloud, options);
    await sync(b, cloud, options);
    a.set("edits", "p1", edited(doc, 1));
    b.set("edits", "p1", addSnapshot(edited(doc, -2), "B's look"));
    await sync(a, cloud, options);
    expect(await sync(b, cloud, options)).toMatchObject({ merged: 1, conflicts: [{ kind: "edits", key: "p1" }] });
    await sync(a, cloud, options);
    for (const device of [a, b]) {
      const result = device.get("edits", "p1") as EditDocument;
      expect(result.settings.light.exposure).toBe(1);
      expect(result.snapshots.map((s) => s.name)).toEqual(["B's look", CONFLICT_SNAPSHOT_NAME]);
      expect(result.snapshots[1].settings.light.exposure).toBe(-2);
    }
  });

  it("deletes on the other device, unless that device changed the record meanwhile", async () => {
    a.set("photos", "p1", photo("p1"));
    a.set("photos", "p2", photo("p2"));
    a.set("edits", "p1", createEditDocument("p1", false));
    await sync(a, cloud, options);
    await sync(b, cloud, options);
    a.delete("photos", "p1");
    a.delete("edits", "p1");
    a.delete("photos", "p2");
    b.set("photos", "p2", photo("p2", { rating: 3 })); // edited on B while deleted on A
    // Two photos; the edit goes with its photo in the cloud.
    expect(await sync(a, cloud, options)).toMatchObject({ deletedThere: 2, errors: [] });
    expect((await t.asService("select count(*)::int as n from public.edits")).rows).toEqual([{ n: 0 }]);
    expect(await sync(b, cloud, options)).toMatchObject({ deletedHere: 2, uploaded: 1 });
    expect([...(await b.list("photos")).keys()]).toEqual(["p2"]);
    expect(await b.list("edits")).toEqual(new Map());
    // The edited photo comes back on A.
    await sync(a, cloud, options);
    expect((a.get("photos", "p2") as Photo).rating).toBe(3);
  });

  it("a record deleted here comes back when the other device changed it first", async () => {
    a.set("photos", "p1", photo("p1"));
    await sync(a, cloud, options);
    await sync(b, cloud, options);
    b.set("photos", "p1", photo("p1", { rating: 4 }));
    await sync(b, cloud, options);
    a.delete("photos", "p1");
    expect(await sync(a, cloud, options)).toMatchObject({ downloaded: 1, deletedThere: 0 });
    expect((a.get("photos", "p1") as Photo).rating).toBe(4);
    expect((await t.asService("select count(*)::int as n from public.photos")).rows).toEqual([{ n: 1 }]);
  });

  it("never overwrites a change made on this device during the sync", async () => {
    a.set("photos", "p1", photo("p1"));
    await sync(a, cloud, options);
    await sync(b, cloud, options);
    a.set("photos", "p1", photo("p1", { rating: 1 }));
    await sync(a, cloud, options);
    // While B downloads the new rating, the user labels the photo on B.
    b.beforeReplace = (kind, key) => {
      if (kind === "photos" && key === "p1") b.set("photos", "p1", photo("p1", { colorLabel: "red" }));
      b.beforeReplace = undefined;
    };
    expect(await sync(b, cloud, options)).toMatchObject({ deferred: 1 });
    expect(b.get("photos", "p1")).toEqual(photo("p1", { colorLabel: "red" }));
    // The next sync merges both.
    expect(await sync(b, cloud, options)).toMatchObject({ merged: 1 });
    await sync(a, cloud, options);
    expect(a.get("photos", "p1")).toEqual(photo("p1", { rating: 1, colorLabel: "red" }));
  });

  it("a change made here while a merge is saved is merged next time, losing nothing (photos)", async () => {
    a.set("photos", "p1", photo("p1"));
    await sync(a, cloud, options);
    await sync(b, cloud, options);
    a.set("photos", "p1", photo("p1", { rating: 3 }));
    await sync(a, cloud, options);
    b.set("photos", "p1", photo("p1", { favorite: true }));
    // While B saves the merge, the user labels the photo on B.
    b.beforeReplace = (kind, key) => {
      if (kind === "photos" && key === "p1") b.set("photos", "p1", photo("p1", { favorite: true, colorLabel: "red" }));
      b.beforeReplace = undefined;
    };
    expect(await sync(b, cloud, options)).toMatchObject({ deferred: 1 });
    await sync(b, cloud, options);
    await sync(a, cloud, options);
    const all = photo("p1", { rating: 3, favorite: true, colorLabel: "red" });
    expect(a.get("photos", "p1")).toEqual(all);
    expect(b.get("photos", "p1")).toEqual(all);
  });

  it("a change made here while a merge is saved is merged next time, losing nothing (edits)", async () => {
    const doc = createEditDocument("p1", false);
    a.set("photos", "p1", photo("p1"));
    a.set("edits", "p1", doc);
    await sync(a, cloud, options);
    await sync(b, cloud, options);
    a.set("edits", "p1", edited(doc, 1));
    await sync(a, cloud, options);
    const minus = edited(doc, -1);
    b.set("edits", "p1", minus);
    b.beforeReplace = (kind) => {
      if (kind !== "edits") return;
      const s = cloneSettings(minus.settings);
      s.light.contrast = 30;
      b.set("edits", "p1", commitEdit(minus, s, "Contrast"));
      b.beforeReplace = undefined;
    };
    await sync(b, cloud, options);
    await sync(b, cloud, options);
    await sync(a, cloud, options);
    for (const device of [a, b]) {
      const result = device.get("edits", "p1") as EditDocument;
      // A's edit is the document; B's versions are snapshots: none is lost.
      expect(result.settings.light.exposure).toBe(1);
      const kept = result.snapshots.map((x) => [x.settings.light.exposure, x.settings.light.contrast]);
      expect(kept).toContainEqual([-1, 30]);
    }
  });

  it("export presets made on two devices before their first sync are both kept", async () => {
    a.set("settings", "export.presets", [{ id: "w", name: "Web" }]);
    b.set("settings", "export.presets", [{ id: "p", name: "Print" }]);
    await sync(a, cloud, options);
    expect(await sync(b, cloud, options)).toMatchObject({ merged: 1, conflicts: [] });
    await sync(a, cloud, options);
    for (const device of [a, b]) {
      expect(device.get("settings", "export.presets")).toEqual([{ id: "w", name: "Web" }, { id: "p", name: "Print" }]);
    }
  });

  it("a preset's settings changed on both devices are kept whole (the cloud's), not mixed", async () => {
    const preset = { id: "pr1", name: "Look", settings: { light: { exposure: 0, contrast: 0 } } };
    a.set("presets", "pr1", preset);
    await sync(a, cloud, options);
    await sync(b, cloud, options);
    a.set("presets", "pr1", { ...preset, settings: { light: { exposure: 1, contrast: 0 } } });
    b.set("presets", "pr1", { ...preset, name: "Look 2", settings: { light: { exposure: 0, contrast: 30 } } });
    await sync(a, cloud, options);
    expect((await sync(b, cloud, options)).conflicts).toEqual([{ kind: "presets", key: "pr1" }]);
    expect(b.get("presets", "pr1")).toEqual({ ...preset, name: "Look 2", settings: { light: { exposure: 1, contrast: 0 } } });
  });

  it("does not delete most of a kind here when the cloud listing misses it", async () => {
    for (let i = 0; i < 12; i++) a.set("albums", `al${i}`, { id: `al${i}` });
    await sync(a, cloud, options);
    // A listing that is cut short (as an API row limit would) shows only two albums.
    const partial: RemoteSide = {
      ...cloud,
      revisions: async (kind) => new Map([...(await cloud.revisions(kind))].slice(0, kind === "albums" ? 2 : undefined)),
    };
    const report = await sync(a, partial, options);
    expect(report.deletedHere).toBe(0);
    expect(report.errors).toEqual([{ kind: "albums", key: "*", message: expect.stringMatching(/10 of 12 records are missing/) }]);
    expect((await a.list("albums")).size).toBe(12);
    // A real delete of a few records still goes through.
    await t.asService("delete from public.albums where id in ('al0', 'al1')");
    expect(await sync(a, cloud, options)).toMatchObject({ deletedHere: 2, errors: [] });
  });

  it("reports what the plan does not allow and syncs the rest", async () => {
    await t.asService("update public.plans set max_photos = 1 where id = 'free'");
    a.set("photos", "p1", photo("p1"));
    a.set("photos", "p2", photo("p2"));
    a.set("albums", "al1", { id: "al1", name: "Trip" });
    const report = await sync(a, cloud, options);
    expect(report.uploaded).toBe(2);
    expect(report.errors).toEqual([{ kind: "photos", key: "p2", message: expect.stringMatching(/at most 1 photos/) }]);
    expect(a.get("photos", "p2")).toBeDefined(); // still on this device
    // An edit of a photo that is not in the cloud cannot be stored there either.
    a.set("edits", "p2", createEditDocument("p2", false));
    expect((await sync(a, cloud, options)).errors.map((e) => e.key)).toEqual(["p2", "p2"]);
  });

  it("a kind the cloud cannot list is reported and left alone; the other kinds still sync", async () => {
    a.set("photos", "p1", photo("p1"));
    a.set("albums", "al1", { id: "al1", name: "Trip" });
    await sync(a, cloud, options);
    const offlineAlbums: RemoteSide = {
      ...cloud,
      revisions: (kind) => (kind === "albums" ? Promise.reject(new Error("Listing albums: network down")) : cloud.revisions(kind)),
    };
    a.set("photos", "p1", photo("p1", { rating: 4 }));
    const report = await sync(a, offlineAlbums, options);
    expect(report.errors).toEqual([{ kind: "albums", key: "*", message: "Listing albums: network down" }]);
    expect(report.uploaded).toBe(1);
    expect(a.get("albums", "al1")).toEqual({ id: "al1", name: "Trip" });
  });

  it("another account's devices see none of it", async () => {
    a.set("photos", "p1", photo("p1"));
    await sync(a, cloud, options);
    const other = pgliteRemote(t, await t.createUser("other@example.test"));
    expect(await sync(b, other, options)).toEqual(quiet);
    expect(await b.list("photos")).toEqual(new Map());
  });
});

describe("accounts", () => {
  const accountA = { id: "", email: "a@example.test" };
  const accountB = { id: "", email: "b@example.test" };
  const always = () => true;

  beforeEach(async () => {
    accountA.id = uid;
    accountB.id = await t.createUser(accountB.email);
  });

  function catalog(device: MemoryLocal): void {
    for (let i = 0; i < 4; i++) device.set("albums", `al${i}`, { id: `al${i}`, name: `Album ${i}` });
    device.set("presets", "pr1", { id: "pr1", name: "Mine", settings: {} });
    device.set("settings", "export.presets", [{ id: "e1" }]);
  }

  it("a catalog synced with one account is not synced with another (nothing deleted)", async () => {
    catalog(a);
    expect(await syncAs(a, cloud, accountA, always, options)).toMatchObject({ uploaded: 6 });
    const asB = pgliteRemote(t, accountB.id);
    await expect(syncAs(a, asB, accountB, always, options)).rejects.toThrow(AccountMismatchError);
    await expect(syncAs(a, asB, accountB, always, options)).rejects.toThrow(/syncs with a@example\.test/);
    expect((await a.list("albums")).size).toBe(4);
    expect((await a.list("presets")).size).toBe(1);
    expect((await asB.revisions("albums")).size).toBe(0);
    // Signing in with A again just syncs.
    expect(await syncAs(a, cloud, accountA, always, options)).toEqual(quiet);
  });

  it("switching the catalog to another account combines both, deleting nothing", async () => {
    catalog(a);
    await syncAs(a, cloud, accountA, always, options);
    const asB = pgliteRemote(t, accountB.id);
    const deviceOfB = new MemoryLocal();
    deviceOfB.set("albums", "b1", { id: "b1", name: "B's album" });
    await syncAs(deviceOfB, asB, accountB, always, options);

    await switchAccount(a, accountB);
    const report = await syncAs(a, asB, accountB, always, options);
    expect(report).toMatchObject({ uploaded: 6, downloaded: 1, deletedHere: 0, deletedThere: 0, errors: [] });
    expect((await a.list("albums")).size).toBe(5);
    expect((await asB.revisions("albums")).size).toBe(5);
    // A's cloud is as it was.
    expect((await cloud.revisions("albums")).size).toBe(4);
  });

  it("stops when the signed-in account changes during the sync", async () => {
    catalog(a);
    await syncAs(a, cloud, accountA, always, options);
    for (const key of ["al0", "al1"]) a.set("albums", key, { id: key, name: "Renamed" });
    let calls = 0;
    const report = await syncAs(a, cloud, accountA, () => ++calls <= 2, options);
    expect(report.errors.length).toBeGreaterThan(0);
    expect(report.errors.every((e) => /account changed/.test(e.message))).toBe(true);
    expect(report.uploaded + report.deletedHere + report.deletedThere).toBe(0);
    expect((await a.list("albums")).size).toBe(4);
  });
});
