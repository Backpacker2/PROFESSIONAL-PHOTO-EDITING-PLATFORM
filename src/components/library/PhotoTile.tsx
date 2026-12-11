"use client";

import type { MouseEvent } from "react";
import type { Photo } from "@/modules/catalog/types";
import { usePreviewUrl } from "@/state/thumbnails";
import { LABEL_COLORS, PhotoBadges, Stars } from "./PhotoBadges";

/** Grid cell: thumbnail, selection frame, badges, rating. */
export function PhotoTile({
  photo,
  size,
  selected,
  active,
  edited,
  stackSize,
  onClick,
  onDoubleClick,
}: {
  photo: Photo;
  size: number;
  selected: boolean;
  active: boolean;
  edited: boolean;
  stackSize?: number;
  onClick(e: MouseEvent): void;
  onDoubleClick(): void;
}) {
  const url = usePreviewUrl(photo.id, "thumbnail");
  const dimmed = photo.flag === "reject";
  return (
    <div
      role="gridcell"
      aria-selected={selected}
      data-testid="photo-tile"
      data-photo-id={photo.id}
      title={photo.fileName}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      className={`group relative flex cursor-default flex-col rounded-sm border p-1.5 ${
        active ? "border-accent bg-panel-3" : selected ? "border-line-strong bg-panel-3" : "border-transparent bg-panel-2 hover:bg-panel-3"
      }`}
      style={{ width: size, height: size + 22 }}
    >
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden">
        {url ? (
          // eslint-disable-next-line @next/next/no-img-element -- local object URLs, no optimisation possible
          <img src={url} alt={photo.fileName} draggable={false} className={`max-h-full max-w-full object-contain shadow ${dimmed ? "opacity-40" : ""}`} />
        ) : (
          <div className="h-1/2 w-2/3 animate-pulse rounded bg-panel-3" />
        )}
        <div className="absolute left-0.5 top-0.5 flex items-center gap-1">
          <PhotoBadges photo={photo} edited={edited} stackSize={stackSize} />
        </div>
      </div>
      <div className="flex h-5 items-center justify-between gap-1 pt-1 text-[10px] text-dim">
        <span className="truncate">{photo.copyName ? `${photo.fileName} · ${photo.copyName}` : photo.fileName}</span>
        <span className="flex shrink-0 items-center gap-1">
          <Stars rating={photo.rating} />
          {photo.colorLabel && <span className={`h-2 w-2 rounded-full ${LABEL_COLORS[photo.colorLabel]}`} aria-label={`${photo.colorLabel} label`} />}
        </span>
      </div>
    </div>
  );
}
