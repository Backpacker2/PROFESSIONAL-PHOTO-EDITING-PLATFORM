import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";
import { createId } from "@/lib/id";
import { addPhoto } from "@/modules/catalog/repository";
import type { Photo } from "@/modules/catalog/types";
import { useCatalog } from "./catalogStore";
import { getDb } from "./db";

/** Lets a test hold the catalog's read open (IndexedDB in browsers runs other writes meanwhile). */
const gate = vi.hoisted(() => ({ hold: null as Promise<void> | null }));
vi.mock("@/modules/catalog/repository", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/catalog/repository")>();
  return {
    ...actual,
    listEdits: async (...args: Parameters<typeof actual.listEdits>) => {
      const edits = await actual.listEdits(...args);
      if (gate.hold) await gate.hold;
      return edits;
    },
  };
});

function photo(partial: Partial<Photo>): Photo {
  return {
    id: createId(),
    fileName: "a.tif",
    kind: "tiff",
    mimeType: "image/tiff",
    fileSize: 3,
    hash: createId(),
    importedAt: 1000,
    folder: "2024",
    metadata: {},
    width: 100,
    height: 80,
    rating: 0,
    flag: null,
    colorLabel: null,
    favorite: false,
    albumIds: [],
    ...partial,
  };
}

describe("catalog load", () => {
  it("judges 'edited' against the defaults the photo develops with", async () => {
    const db = await getDb();
    const previews = { thumbnail: new Blob(), preview: new Blob() };
    // A scene-referred merge gets the RAW defaults (sharpening, noise reduction): untouched, it is not edited.
    const merged = photo({ sceneLinear: true });
    await addPhoto(db, merged, new Blob([new Uint8Array(3)]), previews);
    const plain = photo({});
    await addPhoto(db, plain, new Blob([new Uint8Array(3)]), previews);
    await useCatalog.getState().load();
    expect(useCatalog.getState().editedIds.has(merged.id)).toBe(false);
    expect(useCatalog.getState().editedIds.has(plain.id)).toBe(false);
  });
});

describe("catalog reload (after a sync)", () => {
  it("shows what another writer stored, and never undoes a change made while it reads", async () => {
    const db = await getDb();
    const previews = { thumbnail: new Blob(), preview: new Blob() };
    const p = photo({});
    await addPhoto(db, p, new Blob([new Uint8Array(3)]), previews);
    await useCatalog.getState().load();
    // Stored by sync behind the store's back.
    await db.put("photos", { ...p, rating: 2 });
    await useCatalog.getState().reload();
    expect(useCatalog.getState().photos.find((x) => x.id === p.id)?.rating).toBe(2);
    // A rating given while the reload still reads (held after reading the photos): the reload
    // must not put the old rating back.
    let release = () => {};
    gate.hold = new Promise<void>((resolve) => (release = resolve));
    const reloading = useCatalog.getState().reload();
    await useCatalog.getState().update([p.id], () => ({ rating: 5 }));
    gate.hold = null;
    release();
    await reloading;
    expect(useCatalog.getState().photos.find((x) => x.id === p.id)?.rating).toBe(5);
  });
});
