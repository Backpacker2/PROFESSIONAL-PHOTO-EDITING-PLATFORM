import { describe, expect, it } from "vitest";
import type { Album, Photo } from "@/modules/catalog/types";
import { folderTree, visiblePhotos } from "./visiblePhotos";

function photo(id: string, patch: Partial<Photo> = {}): Photo {
  return {
    id,
    fileName: `${id}.jpg`,
    kind: "jpeg",
    mimeType: "image/jpeg",
    fileSize: 1,
    hash: id,
    importedAt: 1_000,
    folder: "2024/Trip",
    metadata: {},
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

const base = { filter: {}, sort: "fileName" as const, descending: false, albums: [] as Album[], editedIds: new Set<string>() };

describe("visiblePhotos", () => {
  const photos = [
    photo("b", { favorite: true, rating: 4 }),
    photo("a", { folder: "2023/Home", albumIds: ["al"] }),
    photo("c", { deletedAt: 5 }),
    photo("d", { stackId: "s", stackTop: false }),
    photo("e", { stackId: "s", stackTop: true }),
  ];

  it("hides trashed photos and collapses stacks to their cover", () => {
    expect(visiblePhotos(photos, { ...base, source: { kind: "all" } }).map((p) => p.id)).toEqual(["a", "b", "e"]);
  });

  it("shows only trashed photos in the trash", () => {
    expect(visiblePhotos(photos, { ...base, source: { kind: "trash" } }).map((p) => p.id)).toEqual(["c"]);
  });

  it("filters by folder (including subfolders), favourites and album", () => {
    expect(visiblePhotos(photos, { ...base, source: { kind: "folder", folder: "2023" } }).map((p) => p.id)).toEqual(["a"]);
    expect(visiblePhotos(photos, { ...base, source: { kind: "favorites" } }).map((p) => p.id)).toEqual(["b"]);
    const albums: Album[] = [{ id: "al", name: "Best", kind: "album", createdAt: 0 }];
    expect(visiblePhotos(photos, { ...base, albums, source: { kind: "album", albumId: "al" } }).map((p) => p.id)).toEqual(["a"]);
  });

  it("evaluates smart collections", () => {
    const albums: Album[] = [
      { id: "smart", name: "4+", kind: "smart", createdAt: 0, match: "all", rules: [{ field: "rating", op: "gte", value: 4 }] },
    ];
    expect(visiblePhotos(photos, { ...base, albums, source: { kind: "album", albumId: "smart" } }).map((p) => p.id)).toEqual(["b"]);
  });

  it("lists recently added photos only", () => {
    const recent = [photo("new", { importedAt: 10_000_000_000 }), photo("old", { importedAt: 1 })];
    const out = visiblePhotos(recent, { ...base, now: 10_000_000_001, source: { kind: "recent" } });
    expect(out.map((p) => p.id)).toEqual(["new"]);
  });

  it("builds the folder tree with parent folders", () => {
    expect(folderTree(photos)).toEqual(["2023", "2023/Home", "2024", "2024/Trip"]);
  });
});
