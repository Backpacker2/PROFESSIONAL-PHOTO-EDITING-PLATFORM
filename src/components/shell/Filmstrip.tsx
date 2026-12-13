"use client";

import { useEffect, useMemo, useRef } from "react";
import { scrollToShow, visibleRange } from "@/lib/virtual";
import type { Photo } from "@/modules/catalog";
import { useCatalog } from "@/state/catalogStore";
import { usePreviewUrl } from "@/state/thumbnails";
import { useView } from "@/state/viewStore";
import { PhotoBadges, Stars } from "../library/PhotoBadges";
import { useScrollViewport } from "../ui/useScrollViewport";

const ITEM_WIDTH = 96;
const GAP = 4;
const STRIDE = ITEM_WIDTH + GAP;
const PADDING = 8;
const OVERSCAN = 4;

/**
 * Horizontal strip of the current photo set; click selects, double-click opens in Develop. Only
 * the items near the visible part are rendered (a catalog can hold tens of thousands of photos).
 */
export function Filmstrip({ photos, onOpen }: { photos: Photo[]; onOpen(photo: Photo): void }) {
  const activeId = useView((s) => s.activeId);
  const selection = useView((s) => s.selection);
  const select = useView((s) => s.select);
  const editedIds = useCatalog((s) => s.editedIds);
  const strip = useRef<HTMLDivElement>(null);
  const viewport = useScrollViewport(strip);
  const selected = useMemo(() => new Set(selection), [selection]);
  const ids = useMemo(() => photos.map((p) => p.id), [photos]);
  const [first, last] = visibleRange(viewport.scrollLeft, viewport.width, STRIDE, photos.length, OVERSCAN, PADDING);

  // Brings the active photo into view when it changes (not when the catalog changes: an import
  // or a sync must not pull the strip back while the user scrolls it).
  const idsNow = useRef(ids);
  useEffect(() => {
    idsNow.current = ids;
  }, [ids]);
  useEffect(() => {
    const el = strip.current;
    const index = activeId ? idsNow.current.indexOf(activeId) : -1;
    if (!el || index < 0) return;
    const left = PADDING + index * STRIDE;
    el.scrollLeft = scrollToShow(el.scrollLeft, el.clientWidth, left - PADDING, left + ITEM_WIDTH + PADDING);
  }, [activeId]);

  return (
    <div ref={strip} className="relative h-full overflow-x-auto" role="listbox" aria-label="Filmstrip" data-testid="filmstrip">
      <div style={{ width: photos.length * STRIDE - GAP + PADDING * 2, height: 1 }} />
      {photos.slice(first, last + 1).map((photo, i) => (
        <div key={photo.id} className="absolute top-1/2 -translate-y-1/2" style={{ left: PADDING + (first + i) * STRIDE }}>
          <FilmstripItem
            photo={photo}
            active={photo.id === activeId}
            selected={selected.has(photo.id)}
            edited={editedIds.has(photo.id)}
            onClick={(e) => select(photo.id, e.shiftKey ? "range" : e.metaKey || e.ctrlKey ? "toggle" : "replace", ids)}
            onDoubleClick={() => onOpen(photo)}
          />
        </div>
      ))}
      {photos.length === 0 && <span className="absolute left-2 top-1/2 -translate-y-1/2 text-xs text-faint">No photos in this view.</span>}
    </div>
  );
}

function FilmstripItem({ photo, active, selected, edited, onClick, onDoubleClick }: {
  photo: Photo;
  active: boolean;
  selected: boolean;
  edited: boolean;
  onClick(e: React.MouseEvent): void;
  onDoubleClick(): void;
}) {
  const url = usePreviewUrl(photo.id, "thumbnail");
  return (
    <div
      role="option"
      aria-selected={selected}
      data-photo-id={photo.id}
      title={photo.fileName}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      className={`relative flex h-[84px] w-[96px] shrink-0 cursor-default items-center justify-center rounded-sm border ${
        active ? "border-accent" : selected ? "border-line-strong" : "border-transparent hover:border-line"
      } bg-panel-2`}
    >
      {url && (
        // eslint-disable-next-line @next/next/no-img-element -- local object URL
        <img src={url} alt="" draggable={false} className={`max-h-[78px] max-w-[90px] object-contain ${photo.flag === "reject" ? "opacity-40" : ""}`} />
      )}
      <span className="absolute left-1 top-1 flex gap-0.5">
        <PhotoBadges photo={photo} edited={edited} />
      </span>
      <span className="absolute bottom-0.5 right-1">
        <Stars rating={photo.rating} size={8} />
      </span>
    </div>
  );
}
