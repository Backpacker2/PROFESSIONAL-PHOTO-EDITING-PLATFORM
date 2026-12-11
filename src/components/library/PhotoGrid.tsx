"use client";

import { useEffect, useRef, useState } from "react";
import type { Photo } from "@/modules/catalog/types";
import { useCatalog } from "@/state/catalogStore";
import { useView } from "@/state/viewStore";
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
  const [viewport, setViewport] = useState({ width: 0, height: 0, scrollTop: 0 });
  const size = useView((s) => s.gridSize);
  const selection = useView((s) => s.selection);
  const activeId = useView((s) => s.activeId);
  const select = useView((s) => s.select);
  const editedIds = useCatalog((s) => s.editedIds);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setViewport({ width: el.clientWidth, height: el.clientHeight, scrollTop: el.scrollTop });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    el.addEventListener("scroll", update, { passive: true });
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", update);
    };
  }, []);

  const cellW = size + GAP;
  const cellH = size + 22 + GAP;
  const columns = Math.max(1, Math.floor((viewport.width - PADDING * 2 + GAP) / cellW));
  const rows = Math.ceil(photos.length / columns);
  const firstRow = Math.max(0, Math.floor((viewport.scrollTop - PADDING) / cellH) - OVERSCAN_ROWS);
  const lastRow = Math.min(rows - 1, Math.ceil((viewport.scrollTop + viewport.height) / cellH) + OVERSCAN_ROWS);
  const ids = photos.map((p) => p.id);

  // Keep the active photo scrolled into view when it changes via keyboard.
  useEffect(() => {
    const el = ref.current;
    if (!el || !activeId || columns <= 0) return;
    const index = photos.findIndex((p) => p.id === activeId);
    if (index < 0) return;
    const top = PADDING + Math.floor(index / columns) * cellH;
    if (top < el.scrollTop) el.scrollTop = top - PADDING;
    else if (top + cellH > el.scrollTop + el.clientHeight) el.scrollTop = top + cellH - el.clientHeight + PADDING;
  }, [activeId, columns, cellH, photos]);

  const visible: Photo[] = [];
  for (let row = firstRow; row <= lastRow; row++) {
    for (let col = 0; col < columns; col++) {
      const p = photos[row * columns + col];
      if (p) visible.push(p);
    }
  }

  return (
    <div ref={ref} role="grid" aria-label="Photos" aria-multiselectable="true" className="relative h-full overflow-y-auto" data-testid="photo-grid">
      <div style={{ height: rows * cellH + PADDING * 2 }} />
      {visible.map((photo) => {
        const index = ids.indexOf(photo.id);
        const row = Math.floor(index / columns);
        const col = index % columns;
        return (
          <div key={photo.id} className="absolute" style={{ top: PADDING + row * cellH, left: PADDING + col * cellW }}>
            <PhotoTile
              photo={photo}
              size={size}
              selected={selection.includes(photo.id)}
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
