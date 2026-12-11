"use client";

import { useMemo, useState } from "react";
import { create } from "zustand";
import { planRename, RENAME_TEMPLATES } from "@/modules/catalog/rename";
import { useCatalog } from "@/state/catalogStore";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";

/** Which photos the rename dialog is open for (null: closed). */
export const useRename = create<{ photoIds: string[] | null; open(ids: string[]): void; close(): void }>((set) => ({
  photoIds: null,
  open: (photoIds) => set({ photoIds: photoIds.length > 0 ? photoIds : null }),
  close: () => set({ photoIds: null }),
}));

const PREVIEW_ROWS = 5;

/**
 * Batch rename: gives the photos new catalog names from a template with tokens. The photos are
 * numbered in the order they are shown in the library. Original files are not changed.
 */
export function RenameDialog({ photoIds, onClose }: { photoIds: string[]; onClose(): void }) {
  const allPhotos = useCatalog((s) => s.photos);
  const update = useCatalog((s) => s.update);
  const [template, setTemplate] = useState(RENAME_TEMPLATES[0].template);
  const [start, setStart] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const photos = useMemo(() => {
    const byId = new Map(allPhotos.map((p) => [p.id, p]));
    return photoIds.map((id) => byId.get(id)).filter((p) => p !== undefined);
  }, [allPhotos, photoIds]);
  const plan = useMemo(() => planRename(photos, template, start), [photos, template, start]);

  const rename = async () => {
    setBusy(true);
    setError(null);
    try {
      const names = new Map(plan.map((p) => [p.id, p.to]));
      await update(
        plan.map((p) => p.id),
        (photo) => ({ fileName: names.get(photo.id) ?? photo.fileName }),
      );
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={`Rename ${photos.length} photo${photos.length === 1 ? "" : "s"}`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={busy || !template.trim() || photos.length === 0} onClick={() => void rename()} data-testid="rename-apply">
            Rename
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-xs">
        <label className="block space-y-1">
          <span className="text-dim">Preset</span>
          <select
            className="input w-full"
            value={RENAME_TEMPLATES.find((t) => t.template === template)?.template ?? ""}
            onChange={(e) => e.target.value && setTemplate(e.target.value)}
            aria-label="Rename preset"
          >
            <option value="">Custom</option>
            {RENAME_TEMPLATES.map((t) => (
              <option key={t.template} value={t.template}>
                {t.label}
              </option>
            ))}
          </select>
        </label>
        <div className="flex gap-2">
          <label className="block flex-1 space-y-1">
            <span className="text-dim">Template</span>
            <input className="input w-full font-mono" value={template} onChange={(e) => setTemplate(e.target.value)} aria-label="Name template" />
          </label>
          <label className="block w-24 space-y-1">
            <span className="text-dim">Start number</span>
            <input
              className="input w-full"
              type="number"
              min={0}
              value={start}
              onChange={(e) => setStart(Math.max(0, Math.floor(Number(e.target.value) || 0)))}
              aria-label="Start number"
            />
          </label>
        </div>
        <p className="text-faint">
          Tokens: {"{name}"} original name, {"{seq:3}"} number with 3 digits, {"{date}"} or {"{date:YYYY-MM-DD}"} capture date, {"{camera}"},{" "}
          {"{folder}"}, {"{title}"}. The extension is kept. Only the name in the catalog changes; original files are not touched.
        </p>
        <div>
          <p className="mb-1 text-dim">Preview</p>
          <ul className="space-y-0.5 rounded border border-line p-2 font-mono" aria-label="Rename preview">
            {plan.slice(0, PREVIEW_ROWS).map((p) => (
              <li key={p.id} className="truncate">
                <span className="text-faint">{p.from}</span> → {p.to}
              </li>
            ))}
            {plan.length > PREVIEW_ROWS && <li className="text-faint">… and {plan.length - PREVIEW_ROWS} more</li>}
          </ul>
        </div>
        {error && (
          <p className="text-danger" role="alert">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
