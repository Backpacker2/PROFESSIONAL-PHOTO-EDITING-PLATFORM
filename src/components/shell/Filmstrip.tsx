"use client";

import { useEffect, useRef } from "react";
import type { Photo } from "@/modules/catalog/types";
import { useCatalog } from "@/state/catalogStore";
import { usePreviewUrl } from "@/state/thumbnails";
import { useView } from "@/state/viewStore";
import { PhotoBadges, Stars } from "../library/PhotoBadges";

/** Horizontal strip of the current photo set; click selects, double-click opens in Develop. */
export function Filmstrip({ photos, onOpen }: { photos: Photo[]; onOpen(photo: Photo): void }) {
  const activeId = useView((s) => s.activeId);
  const selection = useView((s) => s.selection);
  const select = useView((s) => s.select);
  const editedIds = useCatalog((s) => s.editedIds);
  const strip = useRef<HTMLDivElement>(null);
  const ids = photos.map((p) => p.id);

  useEffect(() => {
    strip.current?.querySelector(`[data-photo-id="${activeId}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeId]);

  return (
    <div ref={strip} className="flex h-full items-center gap-1 overflow-x-auto px-2" role="listbox" aria-label="Filmstrip" data-testid="filmstrip">
      {photos.map((photo) => (
        <FilmstripItem
          key={photo.id}
          photo={photo}
          active={photo.id === activeId}
          selected={selection.includes(photo.id)}
          edited={editedIds.has(photo.id)}
          onClick={(e) => select(photo.id, e.shiftKey ? "range" : e.metaKey || e.ctrlKey ? "toggle" : "replace", ids)}
          onDoubleClick={() => onOpen(photo)}
        />
      ))}
      {photos.length === 0 && <span className="text-xs text-faint">No photos in this view.</span>}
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
