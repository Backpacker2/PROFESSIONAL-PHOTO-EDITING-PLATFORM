"use client";

import { create } from "zustand";
import { deepEqual } from "@/lib/deepEqual";
import { analyzeImage, type AutoAnalysis } from "@/modules/develop/auto";
import * as edits from "@/modules/develop/editDocument";
import type { EditDocument } from "@/modules/develop/editDocument";
import type { Histogram } from "@/modules/develop/histogram";
import type { FloatImage } from "@/modules/develop/pipeline/image";
import type { RenderContext } from "@/modules/develop/pipeline/params";
import {
  cloneSettings,
  copyGroups,
  defaultSettingsFor,
  setPath,
  type DevelopSettings,
  type SettingsGroupId,
} from "@/modules/develop/settings";
import { getEdit, getOriginal } from "@/modules/catalog/repository";
import { developsAsRaw, type Photo } from "@/modules/catalog/types";
import { decodeForDevelop, DEVELOP_PREVIEW_SIZE } from "@/modules/import/decode";
import { applyPreset } from "@/modules/presets/apply";
import { mergeEditDocuments } from "@/modules/sync/merge";
import { createId } from "@/lib/id";
import type { Preset } from "@/modules/presets/types";
import { useCatalog } from "./catalogStore";
import { getDb } from "./db";

export interface DevelopSource {
  image: FloatImage;
  fullWidth: number;
  fullHeight: number;
  isRaw: boolean;
}

/**
 * The photo currently open in Develop. `settings` is the live state (it changes while a
 * slider is dragged); `doc` holds the committed history. `commit` turns the live state into
 * a history step and saves it.
 */
interface DevelopState {
  photo: Photo | null;
  status: "idle" | "loading" | "ready" | "error";
  error?: string;
  doc: EditDocument | null;
  settings: DevelopSettings | null;
  source: DevelopSource | null;
  analysis: AutoAnalysis | null;
  histogram: Histogram | null;
  /**
   * A look shown on the photo without changing anything (preset hover). Kept apart from
   * `settings`, so edits and commits never pick it up.
   */
  preview: { label: string; settings: DevelopSettings } | null;
  /** Set when an edit could not be written to the catalog (e.g. storage quota exceeded). */
  saveError: string | null;
  /** Settings copied with "Copy settings", for paste/sync; `sourceId` is the photo they came from. */
  clipboard: { settings: DevelopSettings; groups: SettingsGroupId[]; sourceId: string } | null;

  open(photo: Photo): Promise<void>;
  close(): void;
  /** Live change (no history entry yet). */
  change(path: string, value: unknown): void;
  /** Records the live state as a history step. */
  commit(label: string): Promise<void>;
  /** Replaces the settings and records a history step in one go. */
  apply(settings: DevelopSettings, label: string): Promise<void>;
  undo(): Promise<void>;
  redo(): Promise<void>;
  goToHistory(index: number): Promise<void>;
  reset(): Promise<void>;
  applyPreset(preset: Preset, amount?: number): Promise<void>;
  autoTone(): Promise<void>;
  addSnapshot(name: string): Promise<void>;
  restoreSnapshot(id: string): Promise<void>;
  deleteSnapshot(id: string): Promise<void>;
  copySettings(groups: SettingsGroupId[]): void;
  setHistogram(histogram: Histogram | null): void;
  setPreview(preview: { label: string; settings: DevelopSettings } | null): void;
  renderContext(srcWidth: number, srcHeight: number): RenderContext | null;
  /**
   * After a sync: shows the open photo's stored edit when sync replaced it and nothing is being
   * changed here. An edit in progress keeps its place; its next save merges (see `save`).
   */
  reloadEdit(): Promise<void>;
}

/** Guards against a slow decode of photo A finishing after photo B was opened. */
let openToken = 0;

/** Name of the snapshot that keeps a synced edit Develop's own edit replaced (see `save`). */
export const SYNCED_SNAPSHOT_NAME = "Version from another device (sync)";

/**
 * The edit document of the photo open in Develop as Develop last read or wrote it. Sync can
 * replace the stored document while the photo is open; `save` then sees the difference.
 */
let known: { photoId: string; doc: EditDocument | undefined } | null = null;

/** Saves run one after another, so each compares with what the previous one wrote. */
let saving: Promise<unknown> = Promise.resolve();

/**
 * Stores an edit document and returns what was stored. `basis` is the stored document `doc`
 * was made from, when that may be older than what is stored now (Develop's in-memory one): if
 * sync replaced the document since, the two are merged: `doc` wins and the synced settings
 * are kept as a snapshot, so neither edit is lost.
 */
async function save(doc: EditDocument, photo: Photo, basis?: { doc: EditDocument | undefined }): Promise<EditDocument> {
  const run = saving.then(async () => {
    const db = await getDb();
    const tx = db.transaction("edits", "readwrite");
    const raw = await tx.store.get(photo.id);
    const current = raw ? edits.migrateEditDocument(raw) : undefined;
    const next =
      basis && current && !deepEqual(current, basis.doc)
        ? mergeEditDocuments(basis.doc, current, doc, Date.now(), createId, SYNCED_SNAPSHOT_NAME).value
        : doc;
    await tx.store.put(next);
    await tx.done;
    if (known?.photoId === photo.id) known = { photoId: photo.id, doc: next };
    useCatalog.getState().markEdited(photo.id, edits.isEdited(next, developsAsRaw(photo)));
    return next;
  });
  saving = run.catch(() => undefined);
  return run;
}

/** The open photo's stored document as Develop knows it, as a `basis` for `save`. */
function basisFor(photoId: string): { doc: EditDocument | undefined } | undefined {
  return known?.photoId === photoId ? { doc: known.doc } : undefined;
}

export const useDevelop = create<DevelopState>((set, get) => {
  /** Saves a new document state and mirrors it into the live settings. */
  async function store(doc: EditDocument): Promise<void> {
    const photo = get().photo;
    if (!photo) return;
    set({ doc, settings: cloneSettings(doc.settings), preview: null });
    try {
      const stored = await save(doc, photo, basisFor(photo.id));
      if (get().saveError) set({ saveError: null });
      // Merged with a synced version: show the result, unless the user has moved on.
      if (stored !== doc && get().doc === doc) set({ doc: stored, settings: cloneSettings(stored.settings) });
    } catch (error) {
      // The edit stays on screen; the user is told it is not stored.
      set({ saveError: (error as Error).message || String(error) });
    }
  }

  return {
    photo: null,
    status: "idle",
    doc: null,
    settings: null,
    source: null,
    analysis: null,
    histogram: null,
    preview: null,
    saveError: null,
    clipboard: null,

    async open(photo) {
      if (get().photo?.id === photo.id && get().status !== "error") return;
      const token = ++openToken;
      set({ photo, status: "loading", error: undefined, doc: null, settings: null, source: null, analysis: null, histogram: null, preview: null, saveError: null });
      try {
        const db = await getDb();
        const stored = await getEdit(db, photo.id);
        const doc = stored ?? edits.createEditDocument(photo.id, developsAsRaw(photo));
        if (token !== openToken) return;
        known = { photoId: photo.id, doc: stored };
        set({ doc, settings: cloneSettings(doc.settings) });

        const original = await getOriginal(db, photo);
        if (!original) throw new Error("The original file of this photo is missing from the catalog.");
        const decoded = await decodeForDevelop(original, photo.kind, DEVELOP_PREVIEW_SIZE);
        if (token !== openToken) return;
        const analysis = analyzeImage(decoded.image);
        if (token !== openToken) return;
        set({
          status: "ready",
          analysis,
          source: {
            image: decoded.image,
            // The catalog stores the exact developed size; the decoder's value is a fallback.
            fullWidth: photo.width || decoded.fullWidth,
            fullHeight: photo.height || decoded.fullHeight,
            isRaw: developsAsRaw(photo),
          },
        });
      } catch (error) {
        if (token === openToken) set({ status: "error", error: (error as Error).message || String(error) });
      }
    },

    close() {
      openToken++;
      known = null;
      set({ photo: null, status: "idle", doc: null, settings: null, source: null, analysis: null, histogram: null, preview: null, saveError: null });
    },

    change(path, value) {
      const settings = get().settings;
      if (!settings) return;
      const next = cloneSettings(settings);
      setPath(next, path, value);
      set({ settings: next });
    },

    async commit(label) {
      const { doc, settings } = get();
      // A click without a change (or a key press at a slider's limit) adds no history step.
      if (!doc || !settings || deepEqual(settings, doc.settings)) return;
      await store(edits.commitEdit(doc, settings, label));
    },

    async apply(settings, label) {
      const doc = get().doc;
      if (!doc || deepEqual(settings, doc.settings)) return;
      await store(edits.commitEdit(doc, settings, label));
    },

    async undo() {
      const doc = get().doc;
      if (doc && edits.canUndo(doc)) await store(edits.undo(doc));
    },

    async redo() {
      const doc = get().doc;
      if (doc && edits.canRedo(doc)) await store(edits.redo(doc));
    },

    async goToHistory(index) {
      const doc = get().doc;
      if (doc) await store(edits.goToHistory(doc, index));
    },

    async reset() {
      const photo = get().photo;
      if (photo) await get().apply(defaultSettingsFor(developsAsRaw(photo)), "Reset");
    },

    async applyPreset(preset, amount = 1) {
      const { settings, analysis } = get();
      if (!settings) return;
      const label = amount === 1 ? `Preset: ${preset.name}` : `Preset: ${preset.name} (${Math.round(amount * 100)} %)`;
      await get().apply(applyPreset(settings, preset, amount, analysis ?? undefined), label);
    },

    async autoTone() {
      const { settings, analysis } = get();
      if (!settings || !analysis) return;
      const next = cloneSettings(settings);
      Object.assign(next.light, analysis.tone);
      await get().apply(next, "Auto tone");
    },

    async addSnapshot(name) {
      const doc = get().doc;
      if (doc) await store(edits.addSnapshot(doc, name));
    },

    async restoreSnapshot(id) {
      const doc = get().doc;
      if (doc) await store(edits.restoreSnapshot(doc, id));
    },

    async deleteSnapshot(id) {
      const doc = get().doc;
      if (doc) await store(edits.deleteSnapshot(doc, id));
    },

    copySettings(groups) {
      const { settings, photo } = get();
      if (settings && photo) set({ clipboard: { settings: cloneSettings(settings), groups, sourceId: photo.id } });
    },

    setHistogram(histogram) {
      set({ histogram });
    },

    setPreview(preview) {
      set({ preview });
    },

    async reloadEdit() {
      const run = saving.then(async () => {
        const photo = get().photo;
        if (!photo || known?.photoId !== photo.id) return;
        const stored = await getEdit(await getDb(), photo.id);
        if (!stored || deepEqual(stored, known.doc) || get().photo?.id !== photo.id) return;
        const { doc, settings } = get();
        // Unchanged here: the document is what Develop last read or wrote (none yet: not saved).
        const untouched = doc && settings && deepEqual(settings, doc.settings) && (known.doc === undefined || deepEqual(doc, known.doc));
        if (!untouched) return;
        known = { photoId: photo.id, doc: stored };
        set({ doc: stored, settings: cloneSettings(stored.settings), preview: null });
      });
      saving = run.catch(() => undefined);
      await run;
    },

    renderContext(srcWidth, srcHeight) {
      const { source, analysis } = get();
      if (!source) return null;
      return {
        isRaw: source.isRaw,
        srcWidth,
        srcHeight,
        fullWidth: source.fullWidth,
        fullHeight: source.fullHeight,
        autoWhiteBalance: analysis?.whiteBalance,
        autoCa: analysis?.lateralCa,
      };
    },
  };
});

/**
 * Pastes copied settings onto other photos (batch sync). Works directly on the catalog, so it
 * does not need the photos to be open. Returns the number of photos changed.
 */
export async function pasteSettings(photoIds: string[]): Promise<number> {
  const clipboard = useDevelop.getState().clipboard;
  if (!clipboard) return 0;
  // Pasting onto the photo the settings came from would only add a no-op history step.
  photoIds = photoIds.filter((id) => id !== clipboard.sourceId);
  const db = await getDb();
  const photos = useCatalog.getState().photos;
  let changed = 0;
  for (const id of photoIds) {
    const photo = photos.find((p) => p.id === id);
    if (!photo) continue;
    const doc = (await getEdit(db, id)) ?? edits.createEditDocument(id, developsAsRaw(photo));
    const next = await save(edits.commitEdit(doc, copyGroups(clipboard.settings, doc.settings, clipboard.groups), "Paste settings"), photo);
    changed++;
    // Keep the open photo in sync when it is one of the targets.
    if (useDevelop.getState().photo?.id === id) useDevelop.setState({ doc: next, settings: cloneSettings(next.settings) });
  }
  return changed;
}

/**
 * Applies a develop preset to photos without opening them (batch, workflows). Presets with
 * Auto Tone need the image statistics, so those photos are decoded for the analysis first.
 * Returns the number of photos changed.
 */
export async function applyPresetToPhotos(photoIds: string[], preset: Preset, amount = 1): Promise<number> {
  const db = await getDb();
  const photos = useCatalog.getState().photos;
  let changed = 0;
  for (const id of photoIds) {
    const photo = photos.find((p) => p.id === id);
    if (!photo) continue;
    try {
      // The photo open in Develop starts from its in-memory document: it may hold an edit whose
      // save is still in flight (or failed), which the stored copy does not have yet.
      const open = useDevelop.getState();
      const fromOpen = open.photo?.id === id ? open.doc : null;
      const doc = fromOpen ?? (await getEdit(db, id)) ?? edits.createEditDocument(id, developsAsRaw(photo));
      let analysis: AutoAnalysis | undefined;
      if (preset.adaptive?.autoTone) {
        const original = await getOriginal(db, photo);
        if (!original) throw new Error(`The original file of ${photo.fileName} is missing.`);
        analysis = analyzeImage((await decodeForDevelop(original, photo.kind, DEVELOP_PREVIEW_SIZE)).image);
      }
      const settings = applyPreset(doc.settings, preset, amount, analysis);
      if (deepEqual(settings, doc.settings)) continue;
      const label = amount === 1 ? `Preset: ${preset.name}` : `Preset: ${preset.name} (${Math.round(amount * 100)} %)`;
      const next = await save(edits.commitEdit(doc, settings, label), photo, fromOpen ? basisFor(id) : undefined);
      changed++;
      // Keep the open photo in sync when it is one of the targets.
      if (useDevelop.getState().photo?.id === id) useDevelop.setState({ doc: next, settings: cloneSettings(next.settings), preview: null });
    } catch (error) {
      const done = changed > 0 ? ` (already applied to ${changed} photo${changed === 1 ? "" : "s"})` : "";
      throw new Error(`${(error as Error).message || String(error)}${done}`, { cause: error });
    }
  }
  return changed;
}
