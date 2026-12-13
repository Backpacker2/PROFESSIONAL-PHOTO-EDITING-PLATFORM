"use client";

import { useMemo } from "react";
import { cameraNames, dateRuleDay, dateRuleValue, type SortKey } from "@/modules/catalog";
import type { ColorLabel } from "@/modules/catalog";
import { useCatalog } from "@/state/catalogStore";
import { useLabeling } from "@/state/labeling";
import { useView } from "@/state/viewStore";
import { IconButton } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { LABEL_COLORS } from "./PhotoBadges";

const SORTS: ReadonlyArray<{ value: SortKey; label: string }> = [
  { value: "captureDate", label: "Capture time" },
  { value: "importedAt", label: "Import time" },
  { value: "fileName", label: "File name" },
  { value: "rating", label: "Rating" },
  { value: "fileSize", label: "File size" },
];

/** Search box, attribute filters, sort order and thumbnail size for the library. */
export function FilterBar({ count }: { count: number }) {
  const filter = useView((s) => s.filter);
  const setFilter = useView((s) => s.setFilter);
  const clearFilter = useView((s) => s.clearFilter);
  const sort = useView((s) => s.sort);
  const descending = useView((s) => s.descending);
  const setSort = useView((s) => s.setSort);
  const gridSize = useView((s) => s.gridSize);
  const setGridSize = useView((s) => s.setGridSize);
  const active = Object.values(filter).some((v) => v !== undefined && v !== "");
  const labelling = useLabeling();
  const photos = useCatalog((s) => s.photos);
  const cameras = useMemo(() => cameraNames(photos), [photos]);

  return (
    <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-line bg-panel px-3 py-1.5 text-xs">
      <label className="relative flex w-56 shrink-0 items-center">
        <Icon name="search" size={14} className="pointer-events-none absolute left-2 text-faint" />
        <input
          className="input pl-7"
          placeholder="Search name, camera, keyword, content…"
          value={filter.text ?? ""}
          onChange={(e) => setFilter({ text: e.target.value || undefined })}
          aria-label="Search photos"
          data-testid="search"
        />
      </label>
      <select
        className="input w-28 shrink-0"
        aria-label="Minimum rating"
        value={filter.minRating ?? ""}
        onChange={(e) => setFilter({ minRating: e.target.value ? Number(e.target.value) : undefined })}
      >
        <option value="">Any rating</option>
        {[1, 2, 3, 4, 5].map((n) => (
          <option key={n} value={n}>
            ≥ {n} ★
          </option>
        ))}
      </select>
      <select
        className="input w-28 shrink-0"
        aria-label="Flag"
        value={filter.flag ?? ""}
        onChange={(e) => setFilter({ flag: (e.target.value || undefined) as never })}
      >
        <option value="">Any flag</option>
        <option value="pick">Picked</option>
        <option value="unflagged">Unflagged</option>
        <option value="reject">Rejected</option>
      </select>
      <div className="flex items-center gap-1" role="radiogroup" aria-label="Color label filter">
        {(Object.keys(LABEL_COLORS) as Array<Exclude<ColorLabel, null>>).map((label) => (
          <button
            key={label}
            type="button"
            role="radio"
            aria-checked={filter.colorLabel === label}
            aria-label={`${label} label`}
            className={`h-3.5 w-3.5 rounded-full ${LABEL_COLORS[label]} ${filter.colorLabel === label ? "ring-2 ring-text" : "opacity-60 hover:opacity-100"}`}
            onClick={() => setFilter({ colorLabel: filter.colorLabel === label ? undefined : label })}
          />
        ))}
      </div>
      <select
        className="input w-24 shrink-0"
        aria-label="File type"
        value={filter.kinds?.[0] ?? ""}
        onChange={(e) => setFilter({ kinds: e.target.value ? [e.target.value as never] : undefined })}
      >
        <option value="">All types</option>
        <option value="raw">RAW</option>
        <option value="jpeg">JPEG</option>
        <option value="png">PNG</option>
        <option value="tiff">TIFF</option>
        <option value="webp">WebP</option>
      </select>
      <select
        className="input w-40 shrink-0"
        aria-label="Camera"
        value={filter.camera ?? ""}
        onChange={(e) => setFilter({ camera: e.target.value || undefined })}
      >
        <option value="">Any camera</option>
        {/* A chosen camera stays listed even when no photo of it is left (the filter shows 0). */}
        {[...cameras, ...(filter.camera && !cameras.some((c) => c.toLowerCase() === filter.camera!.toLowerCase()) ? [filter.camera] : [])].map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
      </select>
      <label className="flex shrink-0 items-center gap-1 text-dim">
        Taken
        <input
          type="date"
          className="input w-32"
          aria-label="Taken on or after"
          value={filter.dateFrom !== undefined ? dateRuleDay(filter.dateFrom) : ""}
          max={filter.dateTo !== undefined ? dateRuleDay(filter.dateTo) : undefined}
          onChange={(e) => setFilter({ dateFrom: dateRuleValue(e.target.value, "gte") })}
        />
        –
        <input
          type="date"
          className="input w-32"
          aria-label="Taken on or before"
          value={filter.dateTo !== undefined ? dateRuleDay(filter.dateTo) : ""}
          min={filter.dateFrom !== undefined ? dateRuleDay(filter.dateFrom) : undefined}
          onChange={(e) => setFilter({ dateTo: dateRuleValue(e.target.value, "lte") })}
        />
      </label>
      {active && (
        <button type="button" className="text-accent hover:underline" onClick={clearFilter}>
          Clear filters
        </button>
      )}
      {labelling.error ? (
        <span className="ml-auto max-w-72 truncate text-danger" role="status" title={labelling.error} data-testid="labelling-status">
          Content search unavailable: {labelling.error}
        </span>
      ) : (
        labelling.remaining > 0 && (
          <span className="ml-auto whitespace-nowrap text-faint" role="status" data-testid="labelling-status">
            Finding content for search… {labelling.remaining} left
          </span>
        )
      )}
      <span className={`whitespace-nowrap text-dim ${labelling.error || labelling.remaining > 0 ? "" : "ml-auto"}`} data-testid="photo-count">
        {count} photo{count === 1 ? "" : "s"}
      </span>
      <select className="input w-36 shrink-0" aria-label="Sort by" value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
        {SORTS.map((s) => (
          <option key={s.value} value={s.value}>
            {s.label}
          </option>
        ))}
      </select>
      <IconButton
        icon={descending ? "chevronDown" : "chevronRight"}
        label={descending ? "Descending" : "Ascending"}
        onClick={() => setSort(sort, !descending)}
      />
      <input
        type="range"
        className="pro-slider w-24"
        min={80}
        max={400}
        value={gridSize}
        onChange={(e) => setGridSize(Number(e.target.value))}
        aria-label="Thumbnail size"
      />
    </div>
  );
}
