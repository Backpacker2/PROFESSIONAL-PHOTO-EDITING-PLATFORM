import { deepEqual } from "@/lib/deepEqual";
import type { EditDocument } from "@/modules/develop/editDocument";

/**
 * Merging a record that changed on this device and in the cloud since the last sync.
 *
 * Records are merged three ways against `base`, the version both sides last agreed on: a field
 * changed on one side only takes that side's value; lists of names or ids (album ids, keywords)
 * are merged as sets (additions and removals from both sides); lists of records with ids (export
 * presets) are merged record by record; a field changed on both sides to different values takes
 * the cloud's value, which is reported as a conflict. Edit documents
 * are never merged field by field (settings depend on each other): the cloud's version is kept
 * and this device's settings are added to it as a snapshot, so no edit is lost.
 */

export interface Merged<T> {
  value: T;
  /** True when both sides changed the same field differently (the cloud's value was kept). */
  conflicted: boolean;
}

type Json = unknown;

const isObject = (v: Json): v is Record<string, Json> => typeof v === "object" && v !== null && !Array.isArray(v);
/** Lists of names or ids (album ids, keywords, labels): merged as sets. */
const isNameList = (v: Json): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
/** Lists of records with unique string ids (such as export presets): merged record by record. */
const isRecordList = (v: Json): v is Array<Record<string, Json> & { id: string }> =>
  Array.isArray(v) &&
  v.every((x) => isObject(x) && typeof x.id === "string") &&
  new Set(v.map((x) => (x as { id: string }).id)).size === v.length;

/**
 * Says which fields are merged as one value (changed on both sides: a conflict) instead of
 * field by field, by their path from the record's root.
 */
export type AtomicFields = (path: readonly string[]) => boolean;

/**
 * Three-way merge of JSON values (see the module comment). `base` is undefined when unknown.
 * Other lists (numbers, such as colours, curves and point lists) are single values: their
 * elements belong together.
 */
export function mergeJson(base: Json, local: Json, remote: Json, atomic: AtomicFields = () => false, path: readonly string[] = []): Merged<Json> {
  if (deepEqual(local, remote)) return { value: local, conflicted: false };
  if (deepEqual(base, local)) return { value: remote, conflicted: false };
  if (deepEqual(base, remote)) return { value: local, conflicted: false };
  if (atomic(path)) return { value: remote, conflicted: true };
  if (isObject(local) && isObject(remote)) {
    const b = isObject(base) ? base : {};
    const out: Record<string, Json> = {};
    let conflicted = false;
    for (const key of new Set([...Object.keys(remote), ...Object.keys(local)])) {
      const merged = mergeJson(b[key], local[key], remote[key], atomic, [...path, key]);
      conflicted ||= merged.conflicted;
      if (merged.value !== undefined) out[key] = merged.value;
    }
    return { value: out, conflicted };
  }
  if (isNameList(local) && isNameList(remote) && (base === undefined || isNameList(base))) {
    const b = new Set(base ?? []);
    const l = new Set(local);
    const removedHere = new Set([...b].filter((x) => !l.has(x)));
    const out = remote.filter((x) => !removedHere.has(x));
    for (const x of local) if (!b.has(x) && !out.includes(x)) out.push(x);
    return { value: out, conflicted: false };
  }
  if (isRecordList(local) && isRecordList(remote) && (base === undefined || isRecordList(base))) {
    return mergeRecordLists(base ?? [], local, remote, atomic, path);
  }
  return { value: remote, conflicted: true };
}

/**
 * Lists of records with ids, merged record by record: each record three ways; a record added
 * on one side is kept; a record deleted on one side is deleted unless the other side changed it.
 * The cloud's order is kept, with this device's additions at the end.
 */
function mergeRecordLists(
  base: Array<{ id: string }>,
  local: Array<{ id: string }>,
  remote: Array<{ id: string }>,
  atomic: AtomicFields,
  path: readonly string[],
): Merged<Json> {
  const byId = (list: Array<{ id: string }>) => new Map(list.map((x) => [x.id, x]));
  const b = byId(base);
  const l = byId(local);
  const r = byId(remote);
  const out: Json[] = [];
  let conflicted = false;
  const ids = [...remote.map((x) => x.id), ...local.map((x) => x.id).filter((id) => !r.has(id))];
  for (const id of ids) {
    const [bx, lx, rx] = [b.get(id), l.get(id), r.get(id)];
    if (lx && rx) {
      const merged = mergeJson(bx, lx, rx, atomic, [...path, id]);
      conflicted ||= merged.conflicted;
      out.push(merged.value);
    } else if (rx) {
      // Only in the cloud: new there, or deleted here (kept if the cloud changed it).
      if (!bx || !deepEqual(bx, rx)) out.push(rx);
    } else if (lx) {
      // Only here: new here, or deleted in the cloud (kept if changed here).
      if (!bx || !deepEqual(bx, lx)) out.push(lx);
    }
  }
  return { value: out, conflicted };
}

/** Name of the snapshot that keeps this device's settings after a conflict. */
export const CONFLICT_SNAPSHOT_NAME = "This device's version (sync conflict)";

/**
 * Merges an edit document changed on both sides: the cloud's document, plus the snapshots this
 * device added, plus a snapshot of this device's settings when this device changed them and
 * they differ from the cloud's.
 * (Develop uses it the other way round, with its own edit as `remote`: see developStore.)
 */
export function mergeEditDocuments(
  base: EditDocument | undefined,
  local: EditDocument,
  remote: EditDocument,
  now: number,
  newId: () => string,
  keptName: string = CONFLICT_SNAPSHOT_NAME,
): Merged<EditDocument> {
  if (deepEqual(local, remote)) return { value: local, conflicted: false };
  if (base && deepEqual(base, local)) return { value: remote, conflicted: false };
  if (base && deepEqual(base, remote)) return { value: local, conflicted: false };
  const snapshots = [...remote.snapshots];
  const known = new Set(snapshots.map((s) => s.id));
  // Snapshots added on this side (a snapshot the base had and `remote` lacks was deleted there).
  const before = new Set(base?.snapshots.map((s) => s.id));
  for (const s of local.snapshots) if (!known.has(s.id) && !before.has(s.id)) snapshots.push(s);
  // This side's settings need keeping only if this side changed them.
  const conflicted = !deepEqual(local.settings, remote.settings) && !(base && deepEqual(base.settings, local.settings));
  // Not twice: a merge interrupted before this device saved it already put it in the cloud.
  const kept = snapshots.some((x) => x.name === keptName && deepEqual(x.settings, local.settings));
  if (conflicted && !kept) snapshots.push({ id: newId(), name: keptName, createdAt: now, settings: local.settings });
  return { value: { ...remote, snapshots, updatedAt: Math.max(remote.updatedAt, now) }, conflicted };
}
