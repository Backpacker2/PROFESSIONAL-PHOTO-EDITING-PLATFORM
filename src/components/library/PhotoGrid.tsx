"use client";

import { useEffect, useMemo, useRef } from "react";
import { scrollToShow, visibleRange } from "@/lib/virtual";
import type { Photo } from "@/modules/catalog/types";
import { useCatalog } from "@/state/catalogStore";
import { useView } from "@/state/viewStore";
import { useScrollViewport } from "../ui/useScrollViewport";
import { PhotoTile } from "./PhotoTile";

const GAP = 6;
const PADDING = 8;
const OVERSCAN_ROWS = 2;

/**
 * Virtualised thumbnail grid: only rows near the viewport are rendered, so catalogs with
 * tens of thousands of photos stay smooth.
 */
export function PhotoGrid({ photos, stackSizes, onOpen }: { photos: Photo[]; stackSizes: Map<string, number>; onOpen(photo: Photo): void }) {
  const ref = useRef<HTMLDivElement>(null);
  const viewport = useScrollViewport(ref);
  const size = useView((s) => s.gridSize);
  const selection = useView((s) => s.selection);
  const activeId = useView((s) => s.activeId);
  const select = useView((s) => s.select);
  const editedIds = useCatalog((s) => s.editedIds);
  const selected = useMemo(() => new Set(selection), [selection]);
  const ids = useMemo(() => photos.map((p) => p.id), [photos]);

  const cellW = size + GAP;
  const cellH = size + 22 + GAP;
  const columns = Math.max(1, Math.floor((viewport.width - PADDING * 2 + GAP) / cellW));
  const rows = Math.ceil(photos.length / columns);
  const [firstRow, lastRow] = visibleRange(viewport.scrollTop, viewport.height, cellH, rows, OVERSCAN_ROWS, PADDING);

  // Keep the active photo scrolled into view when it changes via keyboard.
  useEffect(() => {
    const el = ref.current;
    if (!el || !activeId || columns <= 0) return;
    const index = ids.indexOf(activeId);
    if (index < 0) return;
    const top = PADDING + Math.floor(index / columns) * cellH;
    el.scrollTop = scrollToShow(el.scrollTop, el.clientHeight, top - PADDING, top + cellH + PADDING);
  }, [activeId, columns, cellH, ids]);

  const visible: { photo: Photo; index: number }[] = [];
  for (let row = firstRow; row <= lastRow; row++) {
    for (let col = 0; col < columns; col++) {
      const index = row * columns + col;
      if (index < photos.length) visible.push({ photo: photos[index], index });
    }
  }

  return (
    <div ref={ref} role="grid" aria-label="Photos" aria-multiselectable="true" className="relative h-full overflow-y-auto" data-testid="photo-grid">
      <div style={{ height: rows * cellH + PADDING * 2 }} />
      {visible.map(({ photo, index }) => {
        const row = Math.floor(index / columns);
        const col = index % columns;
        return (
          <div key={photo.id} className="absolute" style={{ top: PADDING + row * cellH, left: PADDING + col * cellW }}>
            <PhotoTile
              photo={photo}
              size={size}
              selected={selected.has(photo.id)}
              active={activeId === photo.id}
              edited={editedIds.has(photo.id)}
              stackSize={photo.stackId ? stackSizes.get(photo.stackId) : undefined}
              onClick={(e) => select(photo.id, e.shiftKey ? "range" : e.metaKey || e.ctrlKey ? "toggle" : "replace", ids)}
              onDoubleClick={() => onOpen(photo)}
            />
          </div>
        );
      })}
    </div>
  );
}
