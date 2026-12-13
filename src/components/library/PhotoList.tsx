"use client";

import { useMemo, useRef } from "react";
import type { Photo } from "@/modules/catalog";
import { visibleRange } from "@/lib/virtual";
import { cameraName } from "@/modules/catalog";
import { useView } from "@/state/viewStore";
import { exposureSummary, formatBytes, formatCaptureDate } from "../format";
import { useScrollViewport } from "../ui/useScrollViewport";
import { Stars } from "./PhotoBadges";

/** Fixed row height, so only the rows near the visible part need rendering. */
const ROW_HEIGHT = 28;
/** Extra rows rendered above and below (also covers the sticky header's height). */
const OVERSCAN = 10;
const COLUMNS = ["Name", "Captured", "Camera", "Exposure", "Rating", "Size"];

/** Table view with the main metadata columns; only the rows near the visible part are rendered. */
export function PhotoList({ photos, onOpen }: { photos: Photo[]; onOpen(photo: Photo): void }) {
  const selection = useView((s) => s.selection);
  const select = useView((s) => s.select);
  const ref = useRef<HTMLDivElement>(null);
  const viewport = useScrollViewport(ref);
  const selected = useMemo(() => new Set(selection), [selection]);
  const ids = useMemo(() => photos.map((p) => p.id), [photos]);
  const [first, last] = visibleRange(viewport.scrollTop, viewport.height, ROW_HEIGHT, photos.length, OVERSCAN);
  return (
    <div ref={ref} className="h-full overflow-auto" data-testid="photo-list">
      <table className="w-full text-left text-xs">
        <thead className="sticky top-0 bg-panel text-dim">
          <tr>
            {COLUMNS.map((h) => (
              <th key={h} className="border-b border-line px-3 py-2 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {first > 0 && (
            <tr aria-hidden style={{ height: first * ROW_HEIGHT }}>
              <td colSpan={COLUMNS.length} />
            </tr>
          )}
          {photos.slice(first, last + 1).map((p) => (
            <tr
              key={p.id}
              data-photo-id={p.id}
              aria-selected={selected.has(p.id)}
              style={{ height: ROW_HEIGHT }}
              className={`cursor-default whitespace-nowrap ${selected.has(p.id) ? "bg-panel-3" : "hover:bg-panel-2"}`}
              onClick={(e) => select(p.id, e.shiftKey ? "range" : e.metaKey || e.ctrlKey ? "toggle" : "replace", ids)}
              onDoubleClick={() => onOpen(p)}
            >
              <td className="px-3 py-1.5">{p.fileName}</td>
              <td className="px-3 py-1.5 text-dim">{formatCaptureDate(p.metadata.captureDate)}</td>
              <td className="px-3 py-1.5 text-dim">{cameraName(p)}</td>
              <td className="px-3 py-1.5 text-dim">{exposureSummary(p)}</td>
              <td className="px-3 py-1.5">
                <Stars rating={p.rating} />
              </td>
              <td className="px-3 py-1.5 text-dim">{formatBytes(p.fileSize)}</td>
            </tr>
          ))}
          {last < photos.length - 1 && (
            <tr aria-hidden style={{ height: (photos.length - 1 - last) * ROW_HEIGHT }}>
              <td colSpan={COLUMNS.length} />
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
