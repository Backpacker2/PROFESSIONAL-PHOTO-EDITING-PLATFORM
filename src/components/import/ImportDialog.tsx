"use client";

import { useMemo, useRef, useState, type DragEvent } from "react";
import type { ImportOptions } from "@/modules/import/importPhotos";
import { useCatalog } from "@/state/catalogStore";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Icon } from "../ui/Icon";
import { collectFromDataTransfer, collectFromFileList, type CollectedFiles } from "./collectFiles";

const DEFAULT_FOLDER = "{date:YYYY}/{date:YYYY-MM-DD}";

/**
 * Import: choose files or folders (picker or drag-and-drop), set import options, run the
 * import and show a full report (imported, duplicates, failures, warnings).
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

  const [selection, setSelection] = useState<CollectedFiles>(initial ?? { files: [], skipped: [] });
  const [folder, setFolder] = useState(DEFAULT_FOLDER);
  const [rename, setRename] = useState("");
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [albumId, setAlbumId] = useState("");
  const [presetId, setPresetId] = useState("");
  const [artist, setArtist] = useState("");
  const [copyright, setCopyright] = useState("");
  const [keywords, setKeywords] = useState("");
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const running = progress !== null;

  const add = (more: CollectedFiles) =>
    setSelection((s) => ({ files: [...s.files, ...more.files], skipped: [...s.skipped, ...more.skipped] }));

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
      albumId: albumId || undefined,
      preset: presets.find((p) => p.id === presetId),
      metadata: {
        artist: artist.trim() || undefined,
        copyright: copyright.trim() || undefined,
        keywords: keywords
          .split(",")
          .map((k) => k.trim())
          .filter(Boolean),
      },
    };
    await importFiles(selection.files, options);
    setSelection({ files: [], skipped: [] });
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
            {selection.files.length > 0 && (
              <p className="text-xs" data-testid="import-selection">
                {selection.files.length} photo{selection.files.length === 1 ? "" : "s"} selected
                {selection.skipped.length > 0 && <span className="text-dim"> · {selection.skipped.length} other files ignored</span>}
                <button type="button" className="ml-2 text-accent hover:underline" onClick={() => setSelection({ files: [], skipped: [] })}>
                  Clear
                </button>
              </p>
            )}
          </div>
          <div className="space-y-3 text-xs">
            <Field label="Folder" hint="Tokens: {date:YYYY}, {date:MM}, {date:YYYY-MM-DD}, {camera}">
              <input className="input" value={folder} onChange={(e) => setFolder(e.target.value)} />
            </Field>
            <Field label="Rename files" hint="Empty keeps names. Tokens: {name} {seq:4} {date:YYYYMMDD} {camera} {ext}">
              <input className="input" value={rename} placeholder="{date:YYYYMMDD}_{seq:4}.{ext}" onChange={(e) => setRename(e.target.value)} />
            </Field>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={skipDuplicates} onChange={(e) => setSkipDuplicates(e.target.checked)} />
              Skip photos already in the catalog
            </label>
            <Field label="Add to album">
              <select className="input" value={albumId} onChange={(e) => setAlbumId(e.target.value)}>
                <option value="">None</option>
                {albums.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Apply develop preset">
              <select className="input" value={presetId} onChange={(e) => setPresetId(e.target.value)}>
                <option value="">None</option>
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Artist">
              <input className="input" value={artist} onChange={(e) => setArtist(e.target.value)} />
            </Field>
            <Field label="Copyright">
              <input className="input" value={copyright} onChange={(e) => setCopyright(e.target.value)} />
            </Field>
            <Field label="Keywords" hint="Comma separated">
              <input className="input" value={keywords} onChange={(e) => setKeywords(e.target.value)} />
            </Field>
          </div>
        </div>
      )}
    </Dialog>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-dim">{label}</span>
      {children}
      {hint && <span className="block text-[10px] text-faint">{hint}</span>}
    </label>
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
