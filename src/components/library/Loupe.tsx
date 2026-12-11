"use client";

import type { Photo } from "@/modules/catalog/types";
import { usePreviewUrl } from "@/state/thumbnails";

/** Single large preview (library loupe). Shows the stored preview, which reflects edits. */
export function Loupe({ photo, label }: { photo: Photo | undefined; label?: string }) {
  const url = usePreviewUrl(photo?.id, "preview");
  if (!photo) return <div className="flex h-full items-center justify-center text-sm text-dim">No photo selected</div>;
  return (
    <div className="relative flex h-full items-center justify-center p-4" data-testid="loupe">
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element -- local object URL
        <img src={url} alt={photo.fileName} className="max-h-full max-w-full object-contain shadow-lg" draggable={false} />
      ) : (
        <span className="text-sm text-dim">Loading preview…</span>
      )}
      {label && <span className="absolute left-3 top-3 rounded bg-black/60 px-2 py-0.5 text-xs">{label}</span>}
    </div>
  );
}

/** Two photos side by side (select two photos, press C). */
export function CompareView({ left, right }: { left: Photo | undefined; right: Photo | undefined }) {
  return (
    <div className="grid h-full grid-cols-2 divide-x divide-line" data-testid="compare-view">
      <Loupe photo={left} label={left ? `Select · ${left.fileName}` : undefined} />
      <Loupe photo={right} label={right ? `Candidate · ${right.fileName}` : undefined} />
    </div>
  );
}
