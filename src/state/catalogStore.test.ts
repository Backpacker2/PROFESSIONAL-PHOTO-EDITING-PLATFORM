import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { createId } from "@/lib/id";
import { addPhoto } from "@/modules/catalog/repository";
import type { Photo } from "@/modules/catalog/types";
import { useCatalog } from "./catalogStore";
import { getDb } from "./db";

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
