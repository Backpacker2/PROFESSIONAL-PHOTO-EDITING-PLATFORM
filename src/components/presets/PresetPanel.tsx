"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createId } from "@/lib/id";
import { getPresetFile } from "@/modules/catalog";
import { cloneSettings, getPath, leafPaths, PHOTO_SPECIFIC_GROUPS, SETTINGS_GROUPS, type DeepPartial, type DevelopSettings, type SettingsGroupId } from "@/modules/develop";
import { applyPreset } from "@/modules/presets";
import { serializePepPreset } from "@/modules/presets";
import { PRESET_CATEGORIES, type Preset } from "@/modules/presets";
import { useCatalog } from "@/state/catalogStore";
import { getDb } from "@/state/db";
import { useDevelop } from "@/state/developStore";
import { downloadBlob } from "@/lib/download";
import { Button, IconButton } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Icon } from "../ui/Icon";
import { Section } from "../ui/Section";
import { Slider } from "../ui/Slider";
import { CompatibilityReport, OverallBadge } from "./CompatibilityReport";
import { PresetImportDialog } from "./PresetImportDialog";

type Sort = "name" | "recent";

/**
 * Preset library: search, categories, favourites, hover preview, amount slider and
 * management (rename, duplicate, delete, export, original file, compatibility report).
 */
export function PresetPanel() {
  const presets = useCatalog((s) => s.presets);
  const savePreset = useCatalog((s) => s.savePreset);
  const deletePreset = useCatalog((s) => s.deletePreset);
  const doc = useDevelop((s) => s.doc);
  const analysis = useDevelop((s) => s.analysis);
  const apply = useDevelop((s) => s.apply);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<string>("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [sort, setSort] = useState<Sort>("name");
  const [importing, setImporting] = useState(false);
  const [creating, setCreating] = useState(false);
  const [reportFor, setReportFor] = useState<Preset | null>(null);
  /** The applied preset and the settings it was applied to (for the amount slider). */
  // `updatedAt` identifies the history step the preset created: once anything else is
  // edited the slider disappears, so it can never silently undo later edits.
  const [applied, setApplied] = useState<{ preset: Preset; base: DevelopSettings; amount: number; updatedAt: number } | null>(null);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = presets.filter(
      (p) =>
        (!q || p.name.toLowerCase().includes(q) || p.group.toLowerCase().includes(q)) &&
        (!category || p.category === category) &&
        (!favoritesOnly || p.favorite),
    );
    return list.sort((a, b) => (sort === "name" ? a.name.localeCompare(b.name) : b.createdAt - a.createdAt));
  }, [presets, query, category, favoritesOnly, sort]);

  const groups = useMemo(() => {
    const map = new Map<string, Preset[]>();
    for (const p of visible) map.set(p.group, [...(map.get(p.group) ?? []), p]);
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [visible]);

  // Hover preview: show the preset on the photo without recording anything.
  const preview = (preset: Preset | null) => {
    const settings = useDevelop.getState().settings;
    if (!preset || !settings) return useDevelop.getState().setPreview(null);
    useDevelop.getState().setPreview({ label: preset.name, settings: applyPreset(settings, preset, 1, analysis ?? undefined) });
  };

  const applyAt = async (preset: Preset, base: DevelopSettings, amount: number) => {
    const label = amount === 1 ? `Preset: ${preset.name}` : `Preset: ${preset.name} (${Math.round(amount * 100)} %)`;
    const before = useDevelop.getState().doc?.updatedAt;
    await apply(applyPreset(base, preset, amount, analysis ?? undefined), label);
    const updatedAt = useDevelop.getState().doc?.updatedAt;
    // No history step means the preset changed nothing: there is no amount to adjust.
    if (updatedAt !== undefined && updatedAt !== before) setApplied({ preset, base, amount, updatedAt });
  };

  const rename = async (preset: Preset) => {
    const name = window.prompt("Preset name", preset.name);
    if (name?.trim()) await savePreset({ ...preset, name: name.trim(), updatedAt: Date.now() });
  };
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  /** Focuses a preset's row once it has rendered (its row moves to another list when its folder changes). */
  const focusPreset = (id: string) =>
    requestAnimationFrame(() => {
      const row = listRef.current?.querySelector<HTMLElement>(`[data-preset-id="${CSS.escape(id)}"] [data-testid="preset-item"]`);
      // The search may hide the row in its new folder: then the search field takes focus.
      (row ?? searchRef.current)?.focus();
    });
  const moveToFolder = async (preset: Preset) => {
    const group = window.prompt("Folder name", preset.group);
    if (!group?.trim() || group.trim() === preset.group) return;
    await savePreset({ ...preset, group: group.trim(), updatedAt: Date.now() });
    focusPreset(preset.id);
  };
  const remove = async (preset: Preset) => {
    if (!window.confirm(`Delete preset "${preset.name}"?`)) return;
    await deletePreset(preset.id);
    // The row is gone: the search field is a known place to go on from.
    searchRef.current?.focus();
  };
  const duplicate = async (preset: Preset) => {
    const now = Date.now();
    // The copy is independent; it does not share the original file record.
    await savePreset({ ...structuredClone(preset), id: createId(), name: `${preset.name} copy`, createdAt: now, updatedAt: now, source: preset.source ? { ...preset.source, originalFileId: undefined } : undefined });
  };
  const exportOriginal = async (preset: Preset) => {
    const fileId = preset.source?.originalFileId;
    const file = fileId ? await getPresetFile(await getDb(), fileId) : undefined;
    if (file) downloadBlob(file.blob, file.fileName);
  };

  return (
    <Section
      title="Presets"
      id="presets"
      actions={
        <>
          <IconButton icon="plus" label="Create preset from current settings" disabled={!doc} onClick={() => setCreating(true)} />
          <IconButton icon="import" label="Import presets" onClick={() => setImporting(true)} />
        </>
      }
      testId="preset-panel"
    >
      <div className="space-y-2">
        <input ref={searchRef} className="input" placeholder="Search presets" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search presets" />
        <div className="flex gap-1">
          <select className="input" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Preset category">
            <option value="">All categories</option>
            <option value="Imported">Imported</option>
            <option value="User">User</option>
            {PRESET_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <select className="input w-24" value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort presets">
            <option value="name">Name</option>
            <option value="recent">Newest</option>
          </select>
          <IconButton icon="heart" label="Favorites only" active={favoritesOnly} onClick={() => setFavoritesOnly(!favoritesOnly)} />
        </div>

        {applied && doc && doc.updatedAt === applied.updatedAt && (
          <div className="rounded bg-panel-2 p-2">
            <Slider
              label={`Amount · ${applied.preset.name}`}
              value={Math.round(applied.amount * 100)}
              min={0}
              max={200}
              defaultValue={100}
              unit=" %"
              disabled={!applied.preset.supportsAmount}
              onChange={(v) => {
                setApplied({ ...applied, amount: v / 100 });
                useDevelop.setState({ settings: applyPreset(applied.base, applied.preset, v / 100, analysis ?? undefined) });
              }}
              onCommit={(v) => void applyAt(applied.preset, applied.base, v / 100)}
            />
          </div>
        )}

        {presets.length === 0 && <p className="text-xs text-faint">No presets yet. Import Lightroom presets (XMP, DNG, LRTemplate, ZIP) or create one from your current settings.</p>}
        <div ref={listRef} className="space-y-2" onMouseLeave={() => preview(null)}>
          {groups.map(([group, list]) => (
            <div key={group}>
              <h4 className="pb-1 text-[10px] font-semibold uppercase tracking-wider text-faint">{group}</h4>
              <ul>
                {list.map((preset) => (
                  <li
                    key={preset.id}
                    data-preset-id={preset.id}
                    className="group flex items-center gap-1 rounded px-1 hover:bg-panel-2"
                    onMouseEnter={() => preview(preset)}
                  >
                    <button
                      type="button"
                      className="min-w-0 flex-1 truncate py-1 text-left text-xs text-dim hover:text-text"
                      disabled={!doc}
                      onClick={() => doc && void applyAt(preset, cloneSettings(doc.settings), 1)}
                      data-testid="preset-item"
                    >
                      {preset.name}
                    </button>
                    {preset.compatibility && preset.compatibility.overall !== "full" && (
                      <button
                        type="button"
                        onClick={() => setReportFor(preset)}
                        title="Compatibility report"
                        aria-label={`Compatibility report for ${preset.name}: ${preset.compatibility.overall}`}
                      >
                        <OverallBadge overall={preset.compatibility.overall} />
                      </button>
                    )}
                    {/* Shown on hover and while focus is in the row, so the keyboard reaches them too. */}
                    <span className="hidden items-center group-focus-within:flex group-hover:flex">
                      <IconButton icon="heart" size={12} label={preset.favorite ? "Remove from favorites" : "Add to favorites"} active={preset.favorite} onClick={() => void savePreset({ ...preset, favorite: !preset.favorite })} />
                      <PresetMenu
                        preset={preset}
                        onRename={() => void rename(preset)}
                        onMoveToFolder={() => void moveToFolder(preset)}
                        onDuplicate={() => void duplicate(preset)}
                        onExport={() => downloadBlob(new Blob([serializePepPreset(preset)], { type: "application/json" }), `${preset.name}.pepreset`)}
                        onExportOriginal={preset.source?.originalFileId ? () => void exportOriginal(preset) : undefined}
                        onReport={preset.compatibility ? () => setReportFor(preset) : undefined}
                        onDelete={() => void remove(preset)}
                      />
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
      {importing && <PresetImportDialog onClose={() => setImporting(false)} />}
      {creating && doc && <CreatePresetDialog settings={doc.settings} folders={[...new Set(presets.map((p) => p.group))].sort()} onClose={() => setCreating(false)} />}
      {reportFor?.compatibility && (
        <Dialog title={`Compatibility: ${reportFor.name}`} onClose={() => setReportFor(null)}>
          <CompatibilityReport report={reportFor.compatibility} />
        </Dialog>
      )}
    </Section>
  );
}

/**
 * The "More actions" menu of a preset. It works with the keyboard as well: it opens with focus on
 * its first item; arrows, Home and End move, Escape closes it with focus back on the button, Tab
 * closes it and moves on from the button. An item closes the menu (focus back on the button) before its action runs.
 */
function PresetMenu(props: {
  preset: Preset;
  onRename(): void;
  onMoveToFolder(): void;
  onDuplicate(): void;
  onExport(): void;
  onExportOriginal?: () => void;
  onReport?: () => void;
  onDelete(): void;
}) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const onPointerDown = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node) && !buttonRef.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  const close = () => {
    setOpen(false);
    buttonRef.current?.focus();
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    const at = items.indexOf(document.activeElement as HTMLElement);
    const focus = (i: number) => items[(i + items.length) % items.length]?.focus();
    if (e.key === "ArrowDown") focus(at + 1);
    else if (e.key === "ArrowUp") focus(at - 1);
    else if (e.key === "Home") focus(0);
    else if (e.key === "End") focus(items.length - 1);
    else if (e.key === "Tab") {
      // Focus goes back to the button and Tab then moves on from there, as in other menus.
      close();
      return;
    } else if (e.key === "Escape") close();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const item = (label: string, action?: () => void) =>
    action && (
      <button
        type="button"
        role="menuitem"
        tabIndex={-1}
        className="block w-full px-3 py-1 text-left text-xs outline-none hover:bg-panel-3 focus:bg-panel-3"
        onClick={() => {
          close();
          action();
        }}
      >
        {label}
      </button>
    );
  return (
    <span className="relative">
      <IconButton
        ref={buttonRef}
        icon="more"
        size={12}
        label={`More actions for ${props.preset.name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      />
      {open && (
        <div
          ref={menuRef}
          role="menu"
          aria-label={`Actions for ${props.preset.name}`}
          className="absolute right-0 z-30 mt-1 w-44 rounded border border-line bg-panel py-1 shadow-xl"
          onKeyDown={onKeyDown}
        >
          {item("Rename", props.onRename)}
          {item("Move to folder…", props.onMoveToFolder)}
          {item("Duplicate", props.onDuplicate)}
          {item("Export as .pepreset", props.onExport)}
          {item("Download original file", props.onExportOriginal)}
          {item("Compatibility report", props.onReport)}
          {item("Delete", props.onDelete)}
        </div>
      )}
    </span>
  );
}

/** Saves the chosen setting groups of the current photo as a new preset. */
function CreatePresetDialog({ settings, folders, onClose }: { settings: DevelopSettings; folders: string[]; onClose(): void }) {
  const savePreset = useCatalog((s) => s.savePreset);
  const [name, setName] = useState("");
  const [folder, setFolder] = useState("User Presets");
  const [category, setCategory] = useState<Preset["category"]>("User");
  // Geometry and crop are photo-specific, so they are off by default (as in Lightroom).
  const [groups, setGroups] = useState<SettingsGroupId[]>(SETTINGS_GROUPS.map((g) => g.id).filter((id) => !PHOTO_SPECIFIC_GROUPS.includes(id)));

  const create = async () => {
    const partial: DeepPartial<DevelopSettings> = {};
    for (const group of SETTINGS_GROUPS) {
      if (!groups.includes(group.id)) continue;
      for (const path of group.paths) {
        const value = getPath(settings, path);
        if (value !== null && typeof value === "object" && !Array.isArray(value)) {
          for (const leaf of leafPaths(value)) setDeep(partial, `${path}.${leaf}`, structuredClone(getPath(value, leaf)));
        } else {
          setDeep(partial, path, structuredClone(value));
        }
      }
    }
    const now = Date.now();
    await savePreset({
      id: createId(),
      name: name.trim(),
      group: folder.trim() || "User Presets",
      category,
      favorite: false,
      createdAt: now,
      updatedAt: now,
      supportsAmount: true,
      settings: partial,
      adaptive: {},
    });
    onClose();
  };

  return (
    <Dialog
      title="New preset"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!name.trim() || groups.length === 0} onClick={() => void create()}>
            Create
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-xs">
        <input className="input" placeholder="Preset name" value={name} onChange={(e) => setName(e.target.value)} aria-label="Preset name" autoFocus />
        <input className="input" placeholder="Folder" value={folder} onChange={(e) => setFolder(e.target.value)} aria-label="Folder" list="preset-folders" />
        <datalist id="preset-folders">
          {folders.map((f) => (
            <option key={f} value={f} />
          ))}
        </datalist>
        <select className="input" value={category} onChange={(e) => setCategory(e.target.value as Preset["category"])} aria-label="Category">
          <option value="User">User</option>
          {PRESET_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <fieldset className="grid grid-cols-2 gap-1">
          <legend className="pb-1 text-dim">Include</legend>
          {SETTINGS_GROUPS.map((g) => (
            <label key={g.id} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={groups.includes(g.id)}
                onChange={(e) => setGroups((gs) => (e.target.checked ? [...gs, g.id] : gs.filter((x) => x !== g.id)))}
              />
              {g.label}
            </label>
          ))}
        </fieldset>
        <p className="flex items-center gap-1 text-faint">
          <Icon name="info" size={12} /> Only the checked groups are stored and applied.
        </p>
      </div>
    </Dialog>
  );
}

/** setPath that creates intermediate objects. */
function setDeep(target: Record<string, unknown>, path: string, value: unknown): void {
  const keys = path.split(".");
  let cur = target;
  for (const key of keys.slice(0, -1)) {
    if (typeof cur[key] !== "object" || cur[key] === null) cur[key] = {};
    cur = cur[key] as Record<string, unknown>;
  }
  cur[keys[keys.length - 1]] = value;
}
