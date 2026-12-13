"use client";

import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { createId } from "@/lib/id";
import { getValue, setValue, updateValue } from "@/modules/catalog";
import {
  DEFAULT_IMPORT_SETTINGS,
  IMPORT_PRESETS_KEY,
  keywordList,
  LAST_IMPORT_SETTINGS_KEY,
  normalizeImportPresets,
  normalizeImportSettings,
  type ImportOptions,
  type ImportPreset,
  type ImportSettings,
} from "@/modules/import";
import { useCatalog } from "@/state/catalogStore";
import { getDb } from "@/state/db";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Field } from "../ui/Field";
import { Icon } from "../ui/Icon";
import { collectFromDataTransfer, collectFromFileList, combineSelections, emptySelection, selectionNotes, type CollectedFiles } from "./collectFiles";

/**
 * Import: choose files or folders (picker or drag-and-drop), set import options, run the
 * import and show a full report (imported, duplicates, failures, warnings). The options start
 * from the last import's; they can be saved as named import presets and chosen again.
 */
export function ImportDialog({ onClose, initial }: { onClose(): void; initial?: CollectedFiles }) {
  const allAlbums = useCatalog((s) => s.albums);
  // Filtered outside the selector: a selector must return a stable reference.
  const albums = useMemo(() => allAlbums.filter((a) => a.kind !== "smart"), [allAlbums]);
  const presets = useCatalog((s) => s.presets);
  const importFiles = useCatalog((s) => s.importFiles);
  const progress = useCatalog((s) => s.importProgress);
  const report = useCatalog((s) => s.lastImport);
  const dismiss = useCatalog((s) => s.dismissImportReport);

  const [selection, setSelection] = useState<CollectedFiles>(initial ?? emptySelection());
  const [settings, setSettings] = useState<ImportSettings>(DEFAULT_IMPORT_SETTINGS);
  const [importPresets, setImportPresets] = useState<ImportPreset[]>([]);
  /** The import preset the options come from; "" once they are changed by hand. */
  const [importPresetId, setImportPresetId] = useState("");
  const { folder, rename, skipDuplicates, albumId, developPresetId: presetId, artist, copyright, keywords } = settings;
  /** Set once the user changes an option, so loading the last import's options cannot overwrite it. */
  const touched = useRef(false);
  const patch = (change: Partial<ImportSettings>) => {
    touched.current = true;
    setSettings((s) => ({ ...s, ...change }));
    setImportPresetId("");
  };

  // Start from the last import's options; load the saved import presets.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const db = await getDb();
      const [last, saved] = await Promise.all([getValue(db, LAST_IMPORT_SETTINGS_KEY), getValue(db, IMPORT_PRESETS_KEY)]);
      if (cancelled) return;
      if (last !== undefined && !touched.current) setSettings(normalizeImportSettings(last));
      setImportPresets(normalizeImportPresets(saved));
    })().catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  // Import presets sync between devices: change the stored list (a sync in another tab may
  // have added to it since this dialog read it) instead of writing this dialog's copy back.
  // The stored entries are kept as they are (one saved by a newer app version may have options
  // this version does not know); they are only normalised for this dialog.
  const changePresets = async (change: (stored: unknown[]) => unknown[]) => {
    const stored = await updateValue<unknown[]>(await getDb(), IMPORT_PRESETS_KEY, (current) => change(Array.isArray(current) ? current : []));
    setImportPresets(normalizeImportPresets(stored));
  };
  const chooseImportPreset = (id: string) => {
    const preset = importPresets.find((p) => p.id === id);
    setImportPresetId(preset ? id : "");
    if (!preset) return;
    touched.current = true;
    // An album or develop preset deleted since the preset was saved is left out.
    setSettings({
      ...preset.settings,
      albumId: albums.some((a) => a.id === preset.settings.albumId) ? preset.settings.albumId : "",
      developPresetId: presets.some((p) => p.id === preset.settings.developPresetId) ? preset.settings.developPresetId : "",
    });
  };
  const saveImportPreset = async () => {
    const name = window.prompt("Import preset name")?.trim();
    if (!name) return;
    const preset: ImportPreset = { id: createId(), name, settings };
    await changePresets((stored) => [...stored, preset]);
    setImportPresetId(preset.id);
  };
  const deleteImportPreset = async () => {
    const preset = importPresets.find((p) => p.id === importPresetId);
    if (!preset || !window.confirm(`Delete import preset "${preset.name}"?`)) return;
    await changePresets((stored) => stored.filter((p) => (p as { id?: unknown } | null)?.id !== preset.id));
    setImportPresetId("");
  };
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const running = progress !== null;

  const add = (more: CollectedFiles) => setSelection((s) => combineSelections(s, more));

  const onDrop = async (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    add(await collectFromDataTransfer(e.dataTransfer));
  };

  const start = async () => {
    const options: ImportOptions = {
      folder: folder.trim() || "Imported",
      skipDuplicates,
      renameTemplate: rename.trim() || undefined,
      albumId: albums.some((a) => a.id === albumId) ? albumId : undefined,
      preset: presets.find((p) => p.id === presetId),
      metadata: {
        artist: artist.trim() || undefined,
        copyright: copyright.trim() || undefined,
        keywords: keywordList(keywords),
      },
    };
    // The next import starts from these options (on this device).
    void getDb()
      .then((db) => setValue(db, LAST_IMPORT_SETTINGS_KEY, settings))
      .catch(() => undefined);
    await importFiles(selection.files, options);
    setSelection(emptySelection());
  };

  const close = () => {
    if (running) return;
    dismiss();
    onClose();
  };

  if (report) {
    return (
      <Dialog title="Import finished" onClose={close} footer={<Button variant="primary" onClick={close}>Done</Button>}>
        <div className="space-y-3 text-sm" data-testid="import-report">
          <p>
            <strong>{report.imported.length}</strong> imported
            {report.duplicates.length > 0 && <>, {report.duplicates.length} duplicates skipped</>}
            {report.failed.length > 0 && <>, {report.failed.length} failed</>}.
          </p>
          {report.failed.length > 0 && (
            <ReportList title="Failed" tone="text-danger" items={report.failed.map((f) => `${f.fileName}: ${f.error}${f.retryable ? " (you can try again)" : ""}`)} />
          )}
          {report.warnings.length > 0 && <ReportList title="Warnings" tone="text-warn" items={report.warnings.map((w) => `${w.fileName}: ${w.message}`)} />}
          {report.duplicates.length > 0 && <ReportList title="Duplicates (already in the catalog)" tone="text-dim" items={report.duplicates} />}
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog
      title="Import photos"
      onClose={close}
      wide
      footer={
        <>
          <Button onClick={close} disabled={running}>
            Cancel
          </Button>
          <Button variant="primary" icon="import" onClick={start} disabled={running || selection.files.length === 0} data-testid="start-import">
            Import {selection.files.length || ""} photo{selection.files.length === 1 ? "" : "s"}
          </Button>
        </>
      }
    >
      {running ? (
        <div className="space-y-2 py-6" role="status" aria-live="polite">
          <p className="text-sm">
            Importing {progress.done + 1 > progress.total ? progress.total : progress.done + 1} of {progress.total}
            {progress.current && <span className="text-dim"> — {progress.current}</span>}
          </p>
          <div className="h-1.5 overflow-hidden rounded bg-panel-3">
            <div className="h-full bg-accent transition-all" style={{ width: `${(progress.done / Math.max(1, progress.total)) * 100}%` }} />
          </div>
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-[1fr_260px]">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
            className={`flex min-h-56 flex-col items-center justify-center gap-3 rounded border-2 border-dashed p-6 text-center ${
              dragging ? "border-accent bg-accent/5" : "border-line"
            }`}
          >
            <Icon name="import" size={28} className="text-dim" />
            <p className="text-sm text-dim">Drop photos or folders here</p>
            <div className="flex gap-2">
              <Button onClick={() => fileInput.current?.click()}>Choose files</Button>
              <Button onClick={() => folderInput.current?.click()}>Choose folder</Button>
            </div>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              data-testid="import-file-input"
              accept="image/*,.cr2,.cr3,.arw,.nef,.dng,.raf,.rw2,.orf,.pef,.srw,.tif,.tiff"
              onChange={(e) => e.target.files && add(collectFromFileList(e.target.files))}
            />
            <input
              ref={folderInput}
              type="file"
              hidden
              webkitdirectory=""
              onChange={(e) => e.target.files && add(collectFromFileList(e.target.files))}
            />
            {(selection.files.length > 0 || selectionNotes(selection).length > 0) && (
              <p className="text-xs" data-testid="import-selection">
                {selection.files.length} photo{selection.files.length === 1 ? "" : "s"} selected
                {selectionNotes(selection).map((note) => (
                  <span key={note} className="text-dim">
                    {" "}
                    · {note}
                  </span>
                ))}
                <button type="button" className="ml-2 text-accent hover:underline" onClick={() => setSelection(emptySelection())}>
                  Clear
                </button>
              </p>
            )}
          </div>
          <div className="space-y-3 text-xs">
            <div className="space-y-1">
              <Field label="Import preset">
                <select className="input" value={importPresetId} onChange={(e) => chooseImportPreset(e.target.value)}>
                  <option value="">{importPresets.length ? "Custom" : "None saved"}</option>
                  {importPresets.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </Field>
              <div className="flex gap-1">
                <Button icon="plus" onClick={() => void saveImportPreset()}>
                  Save as preset
                </Button>
                {importPresetId && (
                  <Button variant="ghost" onClick={() => void deleteImportPreset()}>
                    Delete preset
                  </Button>
                )}
              </div>
            </div>
            <Field label="Folder" hint="Tokens: {date:YYYY}, {date:MM}, {date:YYYY-MM-DD}, {camera}">
              <input className="input" value={folder} onChange={(e) => patch({ folder: e.target.value })} />
            </Field>
            <Field label="Rename files" hint="Empty keeps names. Tokens: {name} {seq:4} {date:YYYYMMDD} {camera} {ext}">
              <input className="input" value={rename} placeholder="{date:YYYYMMDD}_{seq:4}.{ext}" onChange={(e) => patch({ rename: e.target.value })} />
            </Field>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={skipDuplicates} onChange={(e) => patch({ skipDuplicates: e.target.checked })} />
              Skip photos already in the catalog
            </label>
            <Field label="Add to album">
              <select className="input" value={albums.some((a) => a.id === albumId) ? albumId : ""} onChange={(e) => patch({ albumId: e.target.value })}>
                <option value="">None</option>
                {albums.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Apply develop preset">
              <select className="input" value={presets.some((p) => p.id === presetId) ? presetId : ""} onChange={(e) => patch({ developPresetId: e.target.value })}>
                <option value="">None</option>
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Artist">
              <input className="input" value={artist} onChange={(e) => patch({ artist: e.target.value })} />
            </Field>
            <Field label="Copyright">
              <input className="input" value={copyright} onChange={(e) => patch({ copyright: e.target.value })} />
            </Field>
            <Field label="Keywords" hint="Comma separated">
              <input className="input" value={keywords} onChange={(e) => patch({ keywords: e.target.value })} />
            </Field>
          </div>
        </div>
      )}
    </Dialog>
  );
}

function ReportList({ title, items, tone }: { title: string; items: string[]; tone: string }) {
  return (
    <div>
      <h3 className={`mb-1 text-xs font-semibold ${tone}`}>{title}</h3>
      <ul className="max-h-40 space-y-0.5 overflow-auto rounded bg-panel-2 p-2 text-xs">
        {items.map((item, i) => (
          <li key={i} className="break-all">
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}
