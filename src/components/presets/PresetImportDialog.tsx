"use client";

import { useRef, useState } from "react";
import { importPresetFiles, type PresetImportItem } from "@/modules/presets/import";
import { PRESET_CATEGORIES, type Preset } from "@/modules/presets/types";
import { useCatalog } from "@/state/catalogStore";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Icon } from "../ui/Icon";
import { CompatibilityReport, OverallBadge } from "./CompatibilityReport";

/**
 * Lightroom preset import: XMP, DNG, LRTemplate, ZIP (nested folders) and .pepreset.
 * Shows a compatibility report per preset before anything is saved; the original files
 * are stored unchanged next to the converted presets.
 */
export function PresetImportDialog({ onClose }: { onClose(): void }) {
  const savePreset = useCatalog((s) => s.savePreset);
  const [items, setItems] = useState<PresetImportItem[]>([]);
  const [category, setCategory] = useState<Preset["category"]>("Imported");
  const [open, setOpen] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const read = async (files: File[]) => {
    const inputs = await Promise.all(files.map(async (f) => ({ name: f.webkitRelativePath || f.name, bytes: new Uint8Array(await f.arrayBuffer()) })));
    setItems((prev) => [...prev, ...importPresetFiles(inputs)]);
  };

  const imported = items.filter((i) => i.status === "imported" && i.preset);
  const save = async () => {
    setSaving(true);
    try {
      for (const item of imported) {
        const fileName = item.path.split("/").pop() ?? item.path;
        await savePreset({ ...item.preset!, category }, item.originalBytes ? { fileName, bytes: item.originalBytes } : undefined);
      }
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      title="Import presets"
      onClose={onClose}
      wide
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={imported.length === 0 || saving} onClick={() => void save()} data-testid="save-presets">
            Add {imported.length} preset{imported.length === 1 ? "" : "s"}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-xs">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation(); // not a photo import
            setDragging(false);
            void read(Array.from(e.dataTransfer.files));
          }}
          className={`flex flex-col items-center gap-2 rounded border-2 border-dashed p-6 text-center ${dragging ? "border-accent bg-accent/5" : "border-line"}`}
        >
          <Icon name="preset" size={24} className="text-dim" />
          <p className="text-dim">Drop XMP, DNG, LRTemplate, ZIP or .pepreset files here</p>
          <Button onClick={() => input.current?.click()}>Choose files</Button>
          <input
            ref={input}
            type="file"
            multiple
            hidden
            accept=".xmp,.dng,.lrtemplate,.zip,.pepreset"
            data-testid="preset-file-input"
            onChange={(e) => e.target.files && void read(Array.from(e.target.files))}
          />
        </div>
        {items.length > 0 && (
          <>
            <label className="flex items-center gap-2">
              <span className="text-dim">Category</span>
              <select className="input w-48" value={category} onChange={(e) => setCategory(e.target.value as Preset["category"])}>
                <option value="Imported">Imported</option>
                {PRESET_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>
            <ul className="divide-y divide-line rounded border border-line" data-testid="preset-import-list">
              {items.map((item, i) => {
                const id = `${i}:${item.path}`;
                return (
                  <li key={id} className="p-2">
                    <div className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate" title={item.path}>
                        {item.preset?.name ?? item.path}
                        <span className="ml-2 text-faint">{item.format?.toUpperCase()}</span>
                      </span>
                      {item.status === "imported" && item.preset?.compatibility && (
                        <>
                          <OverallBadge overall={item.preset.compatibility.overall} />
                          <button type="button" className="text-accent hover:underline" onClick={() => setOpen(open === id ? null : id)}>
                            {open === id ? "Hide report" : "Report"}
                          </button>
                        </>
                      )}
                      {item.status !== "imported" && <span className={item.status === "failed" ? "text-danger" : "text-faint"}>{item.error}</span>}
                    </div>
                    {open === id && item.preset?.compatibility && (
                      <div className="mt-2 rounded bg-panel-2 p-2">
                        <CompatibilityReport report={item.preset.compatibility} />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </Dialog>
  );
}
