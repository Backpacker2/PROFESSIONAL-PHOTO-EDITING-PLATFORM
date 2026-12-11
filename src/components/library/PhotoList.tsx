"use client";

import type { Photo } from "@/modules/catalog/types";
import { cameraName } from "@/modules/catalog/query";
import { useView } from "@/state/viewStore";
import { exposureSummary, formatBytes, formatCaptureDate } from "../format";
import { Stars } from "./PhotoBadges";

/** Table view with the main metadata columns. */
export function PhotoList({ photos, onOpen }: { photos: Photo[]; onOpen(photo: Photo): void }) {
  const selection = useView((s) => s.selection);
  const select = useView((s) => s.select);
  const ids = photos.map((p) => p.id);
  return (
    <div className="h-full overflow-auto" data-testid="photo-list">
      <table className="w-full text-left text-xs">
        <thead className="sticky top-0 bg-panel text-dim">
          <tr>
            {["Name", "Captured", "Camera", "Exposure", "Rating", "Size"].map((h) => (
              <th key={h} className="border-b border-line px-3 py-2 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {photos.map((p) => (
            <tr
              key={p.id}
              data-photo-id={p.id}
              aria-selected={selection.includes(p.id)}
              className={`cursor-default ${selection.includes(p.id) ? "bg-panel-3" : "hover:bg-panel-2"}`}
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
        </tbody>
      </table>
    </div>
  );
}
