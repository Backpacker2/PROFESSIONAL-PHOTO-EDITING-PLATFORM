import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { getEdit, putEdit } from "@/modules/catalog/repository";
import type { Photo } from "@/modules/catalog/types";
import { commitEdit, createEditDocument, type EditDocument } from "@/modules/develop/editDocument";
import { cloneSettings } from "@/modules/develop/settings";
import { getDb } from "./db";
import { SYNCED_SNAPSHOT_NAME, useDevelop } from "./developStore";

/**
 * Develop and sync: sync can replace the stored edit of the photo open in Develop. Nothing
 * may be lost either way: an untouched photo shows the synced edit, an edit made here keeps
 * its place and the synced settings become a snapshot.
 */

let n = 0;
let photo: Photo;

function makePhoto(id: string): Photo {
  return {
    id,
    fileName: `${id}.jpg`,
    kind: "jpeg",
    mimeType: "image/jpeg",
    fileSize: 1,
    hash: "c".repeat(64),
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
  };
}

/** What another device's edit looks like after sync stored it here. */
async function syncedEdit(exposure: number): Promise<EditDocument> {
  const db = await getDb();
  const doc = (await getEdit(db, photo.id)) ?? createEditDocument(photo.id, false);
  const settings = cloneSettings(doc.settings);
  settings.light.exposure = exposure;
  const next = JSON.parse(JSON.stringify(commitEdit(doc, settings, "Other device"))) as EditDocument;
  await putEdit(db, next);
  return next;
}

async function slide(exposure: number): Promise<void> {
  useDevelop.getState().change("light.exposure", exposure);
  await useDevelop.getState().commit("Exposure");
}

const stored = async () => (await getEdit(await getDb(), photo.id))!;
const snapshotsNamed = (doc: EditDocument) => doc.snapshots.filter((s) => s.name === SYNCED_SNAPSHOT_NAME);

beforeEach(async () => {
  photo = makePhoto(`p${++n}`);
  // The photo has no original here: Develop shows an error for the image but holds the edit.
  await useDevelop.getState().open(photo);
  expect(useDevelop.getState().doc).not.toBeNull();
});

describe("Develop while sync replaces the open photo's edit", () => {
  it("saves without snapshots when nothing else wrote the edit", async () => {
    await slide(0.5);
    await slide(1);
    expect((await stored()).settings.light.exposure).toBe(1);
    expect(snapshotsNamed(await stored())).toEqual([]);
  });

  it("an edit made here after a sync keeps its place; the synced settings become a snapshot", async () => {
    await slide(0.5);
    await syncedEdit(-2);
    await slide(1);
    const doc = await stored();
    expect(doc.settings.light.exposure).toBe(1);
    expect(snapshotsNamed(doc).map((s) => s.settings.light.exposure)).toEqual([-2]);
    expect(useDevelop.getState().doc).toEqual(doc);
    // The next save compares with the merged document: no second snapshot.
    await slide(1.5);
    expect(snapshotsNamed(await stored())).toHaveLength(1);
  });

  it("also before the first save: a synced edit of a photo never edited here is kept", async () => {
    await syncedEdit(-1);
    await slide(2);
    const doc = await stored();
    expect(doc.settings.light.exposure).toBe(2);
    expect(snapshotsNamed(doc).map((s) => s.settings.light.exposure)).toEqual([-1]);
  });

  it("an untouched photo shows the synced edit after a sync", async () => {
    await slide(0.5);
    const synced = await syncedEdit(-2);
    await useDevelop.getState().reloadEdit();
    expect(useDevelop.getState().settings?.light.exposure).toBe(-2);
    expect(useDevelop.getState().doc).toEqual(synced);
    // Editing on from there merges nothing.
    await slide(-1);
    expect(snapshotsNamed(await stored())).toEqual([]);
  });

  it("an edit in progress is not replaced; it is merged when committed", async () => {
    await slide(0.5);
    await syncedEdit(-2);
    useDevelop.getState().change("light.exposure", 3); // dragging, not committed yet
    await useDevelop.getState().reloadEdit();
    expect(useDevelop.getState().settings?.light.exposure).toBe(3);
    await useDevelop.getState().commit("Exposure");
    const doc = await stored();
    expect(doc.settings.light.exposure).toBe(3);
    expect(snapshotsNamed(doc).map((s) => s.settings.light.exposure)).toEqual([-2]);
  });

  it("a photo closed and opened again starts from the stored edit", async () => {
    await slide(0.5);
    useDevelop.getState().close();
    await syncedEdit(-2);
    await useDevelop.getState().open(photo);
    expect(useDevelop.getState().settings?.light.exposure).toBe(-2);
    await slide(1);
    expect(snapshotsNamed(await stored())).toEqual([]);
  });
});
