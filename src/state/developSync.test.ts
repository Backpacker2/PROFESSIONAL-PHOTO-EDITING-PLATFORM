import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getEdit, putEdit } from "@/modules/catalog/repository";
import type { Photo } from "@/modules/catalog/types";
import { commitEdit, createEditDocument, type EditDocument } from "@/modules/develop/editDocument";
import { cloneSettings } from "@/modules/develop/settings";
import { useCatalog } from "./catalogStore";
import { getDb } from "./db";
import { SYNCED_SNAPSHOT_NAME, pasteSettings, useDevelop } from "./developStore";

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

  it("quick commits that do not wait for each other's save add no snapshot", async () => {
    const { change, commit } = useDevelop.getState();
    const saves: Promise<void>[] = [];
    for (const exposure of [0.25, 0.5, 0.75, 1]) {
      change("light.exposure", exposure);
      saves.push(commit("Exposure"));
    }
    await Promise.all(saves);
    const doc = await stored();
    expect(doc.settings.light.exposure).toBe(1);
    expect(doc.snapshots).toEqual([]);
    expect(doc.history).toHaveLength(5);
  });

  it("settings pasted onto the open photo while a commit is saving keep that commit", async () => {
    useDevelop.getState().change("light.exposure", 2);
    const saving = useDevelop.getState().commit("Exposure");
    useDevelop.setState({ clipboard: { settings: { ...cloneSettings(useDevelop.getState().settings!), light: { ...useDevelop.getState().settings!.light, contrast: 40 } }, groups: ["light"], sourceId: "elsewhere" } });
    useCatalog.setState({ photos: [photo] });
    expect(await pasteSettings([photo.id])).toBe(1);
    await saving;
    const doc = await stored();
    expect(doc.history.map((h) => h.label).slice(1)).toEqual(["Exposure", "Paste settings"]);
    expect(doc.settings.light.contrast).toBe(40);
    expect(doc.snapshots).toEqual([]);
    expect(useDevelop.getState().doc).toEqual(doc);
  });

  it("a commit made in Develop while settings pasted onto the photo are saving stays on screen", async () => {
    await slide(0.5);
    useDevelop.setState({ clipboard: { settings: { ...cloneSettings(useDevelop.getState().settings!), light: { ...useDevelop.getState().settings!.light, contrast: 40 } }, groups: ["light"], sourceId: "elsewhere" } });
    useCatalog.setState({ photos: [photo] });
    // The user commits while the paste is being written (the paste read the document before).
    let committing: Promise<void> | undefined;
    const put = IDBObjectStore.prototype.put;
    const spy = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(function (this: IDBObjectStore, ...args) {
      committing = slide(1.25);
      return put.apply(this, args);
    });
    expect(await pasteSettings([photo.id])).toBe(1);
    spy.mockRestore();
    await committing;
    const doc = await stored();
    // The commit came last: its settings win, the paste is kept as a snapshot.
    expect(doc.settings.light.exposure).toBe(1.25);
    expect(snapshotsNamed(doc).map((s) => s.settings.light.contrast)).toEqual([40]);
    expect(useDevelop.getState().doc).toEqual(doc);
    expect(useDevelop.getState().settings).toEqual(doc.settings);
  });

  it("commits queued behind a save that merged a synced edit keep its snapshot, once", async () => {
    await slide(0.5);
    await syncedEdit(-2);
    const { change, commit } = useDevelop.getState();
    change("light.exposure", 1);
    const first = commit("Exposure");
    change("light.exposure", 1.5);
    const second = commit("Exposure");
    await Promise.all([first, second]);
    const doc = await stored();
    expect(doc.settings.light.exposure).toBe(1.5);
    expect(snapshotsNamed(doc).map((s) => s.settings.light.exposure)).toEqual([-2]);
    expect(doc.snapshots).toHaveLength(1);
  });

  it("a photo opened again while its last save is pending opens with that save", async () => {
    useDevelop.getState().change("light.exposure", 0.8);
    const saving = useDevelop.getState().commit("Exposure");
    useDevelop.getState().close();
    await useDevelop.getState().open(photo);
    await saving;
    expect(useDevelop.getState().settings?.light.exposure).toBe(0.8);
    await slide(1);
    expect((await stored()).history.map((h) => h.label).slice(1)).toEqual(["Exposure", "Exposure"]);
  });

  it("settings pasted onto the open photo after a sync keep the synced edit as a snapshot", async () => {
    await slide(0.5);
    await syncedEdit(-2);
    useDevelop.setState({ clipboard: { settings: cloneSettings(useDevelop.getState().settings!), groups: ["light"], sourceId: "elsewhere" } });
    useDevelop.getState().clipboard!.settings.light.contrast = 30;
    useCatalog.setState({ photos: [photo] });
    await pasteSettings([photo.id]);
    const doc = await stored();
    expect(doc.settings.light.contrast).toBe(30);
    expect(snapshotsNamed(doc).map((s) => s.settings.light.exposure)).toEqual([-2]);
  });

  it("after a save failed, the next save adds no snapshot", async () => {
    await slide(0.5);
    const put = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(() => {
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    });
    await slide(1);
    expect(useDevelop.getState().saveError).toMatch(/quota/);
    put.mockRestore();
    await slide(1.5);
    const doc = await stored();
    expect(doc.settings.light.exposure).toBe(1.5);
    expect(doc.snapshots).toEqual([]);
    expect(doc.history.map((h) => h.label).slice(1)).toEqual(["Exposure", "Exposure", "Exposure"]);
  });
});
