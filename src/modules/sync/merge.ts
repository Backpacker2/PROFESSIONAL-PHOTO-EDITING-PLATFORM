import { deepEqual } from "@/lib/deepEqual";
import type { EditDocument } from "@/modules/develop/editDocument";

/**
 * Merging a record that changed on this device and in the cloud since the last sync.
 *
 * Records are merged three ways against `base`, the version both sides last agreed on: a field
 * changed on one side only takes that side's value; lists of names or ids (album ids, keywords)
 * are merged as sets (additions and removals from both sides); a field changed on both sides
 * to different values takes the cloud's value, which is reported as a conflict. Edit documents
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
const isPrimitiveList = (v: Json): v is Array<string | number> =>
  Array.isArray(v) && v.every((x) => typeof x === "string" || typeof x === "number");

/** Three-way merge of JSON values (see the module comment). `base` is undefined when unknown. */
export function mergeJson(base: Json, local: Json, remote: Json): Merged<Json> {
  if (deepEqual(local, remote)) return { value: local, conflicted: false };
  if (deepEqual(base, local)) return { value: remote, conflicted: false };
  if (deepEqual(base, remote)) return { value: local, conflicted: false };
  if (isObject(local) && isObject(remote)) {
    const b = isObject(base) ? base : {};
    const out: Record<string, Json> = {};
    let conflicted = false;
    for (const key of new Set([...Object.keys(remote), ...Object.keys(local)])) {
      const merged = mergeJson(b[key], local[key], remote[key]);
      conflicted ||= merged.conflicted;
      if (merged.value !== undefined) out[key] = merged.value;
    }
    return { value: out, conflicted };
  }
  if (isPrimitiveList(local) && isPrimitiveList(remote) && (base === undefined || isPrimitiveList(base))) {
    const b = new Set(base ?? []);
    const l = new Set(local);
    const removedHere = new Set([...b].filter((x) => !l.has(x)));
    const out = remote.filter((x) => !removedHere.has(x));
    for (const x of local) if (!b.has(x) && !out.includes(x)) out.push(x);
    return { value: out, conflicted: false };
  }
  return { value: remote, conflicted: true };
}

/** Name of the snapshot that keeps this device's settings after a conflict. */
export const CONFLICT_SNAPSHOT_NAME = "This device's version (sync conflict)";

/**
 * Merges an edit document changed on both sides: the cloud's document, plus this device's
 * snapshots it does not have, plus a snapshot of this device's settings when they differ.
 */
export function mergeEditDocuments(
  base: EditDocument | undefined,
  local: EditDocument,
  remote: EditDocument,
  now: number,
  newId: () => string,
): Merged<EditDocument> {
  if (deepEqual(local, remote)) return { value: local, conflicted: false };
  if (base && deepEqual(base, local)) return { value: remote, conflicted: false };
  if (base && deepEqual(base, remote)) return { value: local, conflicted: false };
  const snapshots = [...remote.snapshots];
  const known = new Set(snapshots.map((s) => s.id));
  for (const s of local.snapshots) if (!known.has(s.id)) snapshots.push(s);
  const conflicted = !deepEqual(local.settings, remote.settings);
  if (conflicted) snapshots.push({ id: newId(), name: CONFLICT_SNAPSHOT_NAME, createdAt: now, settings: local.settings });
  return { value: { ...remote, snapshots, updatedAt: Math.max(remote.updatedAt, now) }, conflicted };
}
