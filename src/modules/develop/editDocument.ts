import { createId } from "@/lib/id";
import { deepEqual } from "@/lib/deepEqual";
import { sanitizeMasks } from "./masks";
import { sanitizeRetouch } from "./retouch";
import { sanitizePointColors } from "./pointColor";
import { cloneSettings, defaultSettings, defaultSettingsFor, mergeSettings, sanitizeSettingsPatch, type DevelopSettings } from "./settings";

/**
 * The internal edit format ("pep-edit"): everything needed to reproduce an edit, stored
 * separately from the original file. Versioned so older documents can be migrated.
 */

export const EDIT_FORMAT = "pep-edit";
export const EDIT_VERSION = 1;
export const MAX_HISTORY = 200;

export interface HistoryEntry {
  id: string;
  label: string;
  timestamp: number;
  settings: DevelopSettings;
}

export interface Snapshot {
  id: string;
  name: string;
  createdAt: number;
  settings: DevelopSettings;
}

export interface EditDocument {
  format: typeof EDIT_FORMAT;
  version: number;
  photoId: string;
  settings: DevelopSettings;
  /** Undo stack; `historyIndex` points at the entry matching `settings`. */
  history: HistoryEntry[];
  historyIndex: number;
  snapshots: Snapshot[];
  updatedAt: number;
}

export function createEditDocument(photoId: string, isRaw: boolean): EditDocument {
  const settings = defaultSettingsFor(isRaw);
  return {
    format: EDIT_FORMAT,
    version: EDIT_VERSION,
    photoId,
    settings,
    history: [{ id: createId(), label: "Import", timestamp: Date.now(), settings: cloneSettings(settings) }],
    historyIndex: 0,
    snapshots: [],
    updatedAt: Date.now(),
  };
}

/** Records a new state. Anything after the current history position (redo states) is discarded. */
export function commitEdit(doc: EditDocument, settings: DevelopSettings, label: string): EditDocument {
  const history = doc.history.slice(0, doc.historyIndex + 1);
  history.push({ id: createId(), label, timestamp: Date.now(), settings: cloneSettings(settings) });
  const overflow = Math.max(0, history.length - MAX_HISTORY);
  const trimmed = history.slice(overflow);
  return { ...doc, settings: cloneSettings(settings), history: trimmed, historyIndex: trimmed.length - 1, updatedAt: Date.now() };
}

export function canUndo(doc: EditDocument): boolean {
  return doc.historyIndex > 0;
}

export function canRedo(doc: EditDocument): boolean {
  return doc.historyIndex < doc.history.length - 1;
}

/** Moves to a history position (used by undo, redo and clicking an entry in the History panel). */
export function goToHistory(doc: EditDocument, index: number): EditDocument {
  const i = Math.max(0, Math.min(doc.history.length - 1, index));
  return { ...doc, historyIndex: i, settings: cloneSettings(doc.history[i].settings), updatedAt: Date.now() };
}

export function undo(doc: EditDocument): EditDocument {
  return canUndo(doc) ? goToHistory(doc, doc.historyIndex - 1) : doc;
}

export function redo(doc: EditDocument): EditDocument {
  return canRedo(doc) ? goToHistory(doc, doc.historyIndex + 1) : doc;
}

export function addSnapshot(doc: EditDocument, name: string): EditDocument {
  const snapshot: Snapshot = { id: createId(), name, createdAt: Date.now(), settings: cloneSettings(doc.settings) };
  return { ...doc, snapshots: [...doc.snapshots, snapshot], updatedAt: Date.now() };
}

export function renameSnapshot(doc: EditDocument, id: string, name: string): EditDocument {
  return { ...doc, snapshots: doc.snapshots.map((s) => (s.id === id ? { ...s, name } : s)), updatedAt: Date.now() };
}

export function deleteSnapshot(doc: EditDocument, id: string): EditDocument {
  return { ...doc, snapshots: doc.snapshots.filter((s) => s.id !== id), updatedAt: Date.now() };
}

export function restoreSnapshot(doc: EditDocument, id: string): EditDocument {
  const snapshot = doc.snapshots.find((s) => s.id === id);
  return snapshot ? commitEdit(doc, snapshot.settings, `Snapshot: ${snapshot.name}`) : doc;
}

/** Validates and upgrades a stored document. Throws for data that is not an edit document. */
export function migrateEditDocument(data: unknown): EditDocument {
  const doc = data as Partial<EditDocument>;
  if (!doc || doc.format !== EDIT_FORMAT || typeof doc.version !== "number") {
    throw new Error("Not a pep-edit document.");
  }
  if (doc.version > EDIT_VERSION) throw new Error(`Edit document version ${doc.version} is newer than this app.`);
  // Documents saved before masks, spot removal, point colour, creative looks and background replacement existed
  // lack them; stored lists and values are validated (missing values get their defaults, which
  // change nothing).
  const withMasks = (s: DevelopSettings | undefined) => {
    if (!s) return;
    s.masks = sanitizeMasks(s.masks);
    s.retouch = sanitizeRetouch(s.retouch);
    s.pointColors = sanitizePointColors(s.pointColors);
    s.creative = mergeSettings(defaultSettings(), { creative: sanitizeSettingsPatch({ creative: s.creative }).creative ?? {} }).creative;
    s.background = mergeSettings(defaultSettings(), { background: sanitizeSettingsPatch({ background: s.background }).background ?? {} }).background;
  };
  withMasks(doc.settings);
  doc.history?.forEach((h) => withMasks(h.settings));
  doc.snapshots?.forEach((snap) => withMasks(snap.settings));
  return doc as EditDocument;
}

/** True when the current settings differ from the defaults a fresh import would get. */
export function isEdited(doc: EditDocument, isRaw: boolean): boolean {
  return !deepEqual(doc.settings, defaultSettingsFor(isRaw));
}
