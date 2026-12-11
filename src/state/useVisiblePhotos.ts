"use client";

import { useMemo } from "react";
import type { Photo } from "@/modules/catalog/types";
import { useCatalog } from "./catalogStore";
import { useView } from "./viewStore";
import { visiblePhotos } from "./visiblePhotos";

/** Photos for the current source/filter/sort, plus the size of each visible stack. */
export function useVisiblePhotos(): { photos: Photo[]; stackSizes: Map<string, number> } {
  const all = useCatalog((s) => s.photos);
  const albums = useCatalog((s) => s.albums);
  const editedIds = useCatalog((s) => s.editedIds);
  const source = useView((s) => s.source);
  const filter = useView((s) => s.filter);
  const sort = useView((s) => s.sort);
  const descending = useView((s) => s.descending);

  return useMemo(() => {
    const photos = visiblePhotos(all, { source, filter, sort, descending, albums, editedIds });
    const stackSizes = new Map<string, number>();
    for (const p of all) if (p.stackId && !p.deletedAt) stackSizes.set(p.stackId, (stackSizes.get(p.stackId) ?? 0) + 1);
    return { photos, stackSizes };
  }, [all, albums, editedIds, source, filter, sort, descending]);
}
