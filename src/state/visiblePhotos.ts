import { collapseStacks, matchesFilter, matchesSmartCollection, sortPhotos, type PhotoFilter, type SortKey } from "@/modules/catalog/query";
import type { Album, Photo } from "@/modules/catalog/types";
import type { Source } from "./viewStore";

/** "Recently added" covers the last seven days of imports. */
export const RECENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export interface VisibleQuery {
  source: Source;
  filter: PhotoFilter;
  sort: SortKey;
  descending: boolean;
  albums: Album[];
  editedIds: ReadonlySet<string>;
  now?: number;
}

/** The photos shown in the grid/filmstrip for the current source, filter and sort order. */
export function visiblePhotos(photos: Photo[], q: VisibleQuery): Photo[] {
  const now = q.now ?? Date.now();
  const inTrash = q.source.kind === "trash";
  // A workflow step shows exactly its photos: library filters would hide some of them (or hide a
  // photo the moment it is flagged during culling).
  const filter: PhotoFilter = q.source.kind === "workflow" ? { trash: false } : { ...q.filter, trash: inTrash };
  let list = photos.filter((p) => matchesFilter(p, filter));

  switch (q.source.kind) {
    case "recent":
      list = list.filter((p) => now - p.importedAt <= RECENT_WINDOW_MS);
      break;
    case "favorites":
      list = list.filter((p) => p.favorite);
      break;
    case "folder": {
      const folder = q.source.folder;
      list = list.filter((p) => p.folder === folder || p.folder.startsWith(`${folder}/`));
      break;
    }
    case "workflow": {
      const ids = new Set(q.source.photoIds);
      list = list.filter((p) => ids.has(p.id));
      break;
    }
    case "album": {
      const album = q.albums.find((a) => a.id === (q.source as { albumId: string }).albumId);
      if (!album) return [];
      list =
        album.kind === "smart"
          ? list.filter((p) => matchesSmartCollection(p, album.rules ?? [], album.match ?? "all", q.editedIds))
          : list.filter((p) => p.albumIds.includes(album.id));
      break;
    }
  }
  const sorted = sortPhotos(list, q.sort, q.descending);
  // Stacks collapse in normal browsing; the trash shows every photo individually.
  return inTrash ? sorted : collapseStacks(sorted);
}

/** All folder paths (including parents) present in the catalog, sorted. */
export function folderTree(photos: Photo[]): string[] {
  const folders = new Set<string>();
  for (const p of photos) {
    if (p.deletedAt || !p.folder) continue;
    const parts = p.folder.split("/");
    for (let i = 1; i <= parts.length; i++) folders.add(parts.slice(0, i).join("/"));
  }
  return [...folders].sort((a, b) => a.localeCompare(b));
}
