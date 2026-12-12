import { deepEqual } from "@/lib/deepEqual";
import type { EditDocument } from "@/modules/develop/editDocument";
import { mergeEditDocuments, mergeJson, type AtomicFields, type Merged } from "./merge";
import { SYNC_KINDS, type SyncKind } from "./tables";

/**
 * Two-way sync of the local catalog with the cloud.
 *
 * For every record the device keeps a sync base: the cloud revision and the value both sides
 * last agreed on. Comparing the local value with the base says whether it changed here;
 * comparing the cloud's revision with the base's says whether it changed there:
 *
 *   changed here only     → upload (only if the cloud is still at the base revision)
 *   changed there only    → download
 *   changed on both sides → merge (merge.ts), save the result on both sides
 *   deleted on one side   → delete on the other, unless the other side changed it (an edit
 *                           beats a delete: the record comes back)
 *
 * Every cloud write names the revision it expects, so a write that raced with another device
 * changes nothing and the record is picked up again in the next round. Every local write names
 * the value it expects, so an edit made on this device during a sync is never overwritten.
 */

/** The cloud as the engine sees it (one table per kind; see tables.ts). */
export interface RemoteSide {
  /**
   * Key → revision of every record of a kind. Must be complete (page through API limits): a
   * record missing here counts as deleted in the cloud.
   */
  revisions(kind: SyncKind): Promise<Map<string, number>>;
  /** Values and revisions of the given records (missing ones are left out). */
  fetch(kind: SyncKind, keys: string[]): Promise<Map<string, { revision: number; value: unknown }>>;
  /** Creates a record; "exists" when a record with this key is already there. */
  insert(kind: SyncKind, key: string, value: unknown): Promise<number | "exists">;
  /** Replaces a record if it is still at `expected`; "conflict" otherwise. */
  update(kind: SyncKind, key: string, value: unknown, expected: number): Promise<number | "conflict">;
  /** Deletes a record if it is still at `expected`; "conflict" otherwise. */
  remove(kind: SyncKind, key: string, expected: number): Promise<"ok" | "conflict">;
}

/** What both sides last agreed on for one record. */
export interface SyncBase {
  revision: number;
  value: unknown;
}

/** This device's catalog as the engine sees it. */
export interface LocalSide {
  /** Key → value of every record of a kind. */
  list(kind: SyncKind): Promise<Map<string, unknown>>;
  /**
   * Replaces a record (undefined deletes it) if it still equals `expected` (undefined: absent).
   * Returns false, changing nothing, when it was changed in the meantime.
   */
  replace(kind: SyncKind, key: string, expected: unknown, next: unknown): Promise<boolean>;
  /** Sync bases by key. */
  bases(kind: SyncKind): Promise<Map<string, SyncBase>>;
  /** Saves or (with null) forgets a record's sync base. */
  setBase(kind: SyncKind, key: string, base: SyncBase | null): Promise<void>;
  /** The account whose cloud the sync bases belong to (null: none yet). */
  account(): Promise<SyncAccount | null>;
  /** Forgets every sync base and ties the catalog to `account` (see `switchAccount`). */
  resetFor(account: SyncAccount): Promise<void>;
}

/** A cloud account, as the sync bases remember it. */
export interface SyncAccount {
  id: string;
  email: string;
}

/**
 * The catalog syncs with another account than the one signed in. Its sync bases describe that
 * account's cloud: compared with this account's, every record would look deleted there.
 */
export class AccountMismatchError extends Error {
  constructor(readonly boundTo: SyncAccount) {
    super(`This catalog syncs with ${boundTo.email}. Sign in with that account to sync it.`);
    this.name = "AccountMismatchError";
  }
}

/**
 * Syncs as `account`. A catalog that never synced is tied to the account first; one tied to
 * another account is refused (AccountMismatchError) until the user chooses `switchAccount`.
 * `stillSignedIn` is asked before every cloud request: when the session changes during the run,
 * the rest is not done (reported per kind).
 */
export async function syncAs(
  local: LocalSide,
  remote: RemoteSide,
  account: SyncAccount,
  stillSignedIn: () => boolean,
  options: SyncOptions = {},
): Promise<SyncReport> {
  const bound = await local.account();
  if (bound && bound.id !== account.id) throw new AccountMismatchError(bound);
  if (!bound) await local.resetFor(account);
  const check = <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
    (...args: A): Promise<R> => {
      if (!stillSignedIn()) return Promise.reject(new Error("The signed-in account changed during the sync."));
      return call(...args);
    };
  const guarded: RemoteSide = {
    revisions: check(remote.revisions),
    fetch: check(remote.fetch),
    insert: check(remote.insert),
    update: check(remote.update),
    remove: check(remote.remove),
  };
  return sync(local, guarded, options);
}

/**
 * Starts syncing this catalog with `account` instead of the account it synced with: the sync
 * bases are forgotten, so the next sync deletes nothing on either side. Records of both are
 * combined: this catalog's records go to the account's cloud, the cloud's come here, and
 * records on both sides are merged.
 */
export async function switchAccount(local: LocalSide, account: SyncAccount): Promise<void> {
  await local.resetFor(account);
}

export interface SyncReport {
  uploaded: number;
  downloaded: number;
  deletedHere: number;
  deletedThere: number;
  merged: number;
  /** Records where both sides changed the same thing; the cloud's value was kept (see merge.ts). */
  conflicts: Array<{ kind: SyncKind; key: string }>;
  /** Records that could not be synced this time (e.g. a plan limit), with the reason; key "*"
   *  stands for the whole kind. */
  errors: Array<{ kind: SyncKind; key: string; message: string }>;
  /** Records skipped because they changed during the sync; they are synced next time. */
  deferred: number;
}

export interface SyncOptions {
  now?: () => number;
  newId?: () => string;
  /** Limits the kinds synced (default: all, in SYNC_KINDS order). */
  kinds?: readonly SyncKind[];
}

/**
 * Fields merged as one value per kind: a preset's settings and the data that belongs to them
 * depend on each other like an edit's settings do.
 */
const ATOMIC: Partial<Record<SyncKind, AtomicFields>> = {
  presets: (path) => path.length === 1 && ["settings", "adaptive", "source", "compatibility"].includes(path[0]),
};

/**
 * Local deletions in one run above this share of a kind's records (and at least MIN_GUARDED
 * records) are not made: a cloud listing that suddenly misses most records is more likely
 * incomplete than a mass delete on another device. Reported as an error instead.
 */
export const MAX_DELETE_SHARE = 0.5;
const MIN_GUARDED = 10;

export async function sync(local: LocalSide, remote: RemoteSide, options: SyncOptions = {}): Promise<SyncReport> {
  const report: SyncReport = { uploaded: 0, downloaded: 0, deletedHere: 0, deletedThere: 0, merged: 0, conflicts: [], errors: [], deferred: 0 };
  const now = options.now ?? Date.now;
  const newId = options.newId ?? (() => crypto.randomUUID());
  for (const kind of options.kinds ?? SYNC_KINDS) {
    try {
      await syncKind(kind, local, remote, report, now, newId);
    } catch (error) {
      // The kind could not be listed or read (e.g. offline); the other kinds still sync.
      report.errors.push({ kind, key: "*", message: (error as Error).message || String(error) });
    }
  }
  return report;
}

async function syncKind(
  kind: SyncKind,
  local: LocalSide,
  remote: RemoteSide,
  report: SyncReport,
  now: () => number,
  newId: () => string,
): Promise<void> {
  const [values, bases, revisions] = await Promise.all([local.list(kind), local.bases(kind), remote.revisions(kind)]);
  const keys = [...new Set([...values.keys(), ...bases.keys(), ...revisions.keys()])].sort();

  // Download what the cloud has that is new or changed there, in one request.
  const wanted = keys.filter((key) => {
    const revision = revisions.get(key);
    return revision !== undefined && revision !== bases.get(key)?.revision;
  });
  const fetched = wanted.length > 0 ? await remote.fetch(kind, wanted) : new Map<string, { revision: number; value: unknown }>();

  // Deleting here what the cloud no longer lists: refused when it would be most of the kind.
  const deletions = keys.filter((key) => values.has(key) && bases.has(key) && !revisions.has(key) && deepEqual(values.get(key), bases.get(key)!.value));
  const holdDeletions = deletions.length >= MIN_GUARDED && deletions.length > values.size * MAX_DELETE_SHARE;
  if (holdDeletions) {
    report.errors.push({
      kind,
      key: "*",
      message: `${deletions.length} of ${values.size} records are missing from the cloud; they were not deleted on this device.`,
    });
  }

  for (const key of keys) {
    try {
      await syncRecord(kind, key, values.has(key) ? values.get(key) : undefined, bases.get(key), revisions.get(key), fetched.get(key));
    } catch (error) {
      report.errors.push({ kind, key, message: (error as Error).message || String(error) });
    }
  }

  async function syncRecord(
    kind: SyncKind,
    key: string,
    here: unknown,
    base: SyncBase | undefined,
    revision: number | undefined,
    there: { revision: number; value: unknown } | undefined,
  ): Promise<void> {
    const existsHere = here !== undefined;
    const existsThere = revision !== undefined;
    const changedHere = !base || !deepEqual(here, base.value);
    const changedThere = !base || revision !== base.revision;

    if (!existsHere && !existsThere) {
      if (base) await local.setBase(kind, key, null);
      return;
    }

    // Only here: new on this device, or deleted in the cloud.
    if (existsHere && !existsThere) {
      if (base && !changedHere) {
        if (holdDeletions) return;
        if (await local.replace(kind, key, here, undefined)) {
          await local.setBase(kind, key, null);
          report.deletedHere++;
        } else report.deferred++;
        return;
      }
      const inserted = await remote.insert(kind, key, here);
      if (inserted === "exists") return void report.deferred++; // created elsewhere meanwhile
      await local.setBase(kind, key, { revision: inserted, value: here });
      report.uploaded++;
      return;
    }

    // Only there: new in the cloud, or deleted on this device.
    if (!existsHere && existsThere) {
      if (base && !changedThere) {
        if ((await remote.remove(kind, key, revision!)) === "conflict") return void report.deferred++;
        await local.setBase(kind, key, null);
        report.deletedThere++;
        return;
      }
      if (!there) return void report.deferred++; // deleted there since the listing
      if (await local.replace(kind, key, undefined, there.value)) {
        await local.setBase(kind, key, { revision: there.revision, value: there.value });
        report.downloaded++;
      } else report.deferred++;
      return;
    }

    // On both sides.
    if (!changedThere) {
      if (!changedHere) return;
      const updated = await remote.update(kind, key, here, revision!);
      if (updated === "conflict") return void report.deferred++;
      await local.setBase(kind, key, { revision: updated, value: here });
      report.uploaded++;
      return;
    }
    if (!there) return void report.deferred++;
    if (!changedHere || deepEqual(here, there.value)) {
      if (await local.replace(kind, key, here, there.value)) {
        await local.setBase(kind, key, { revision: there.revision, value: there.value });
        if (!deepEqual(here, there.value)) report.downloaded++;
      } else report.deferred++;
      return;
    }
    // Changed on both sides.
    const merged: Merged<unknown> =
      kind === "edits"
        ? mergeEditDocuments(base?.value as EditDocument | undefined, here as EditDocument, there.value as EditDocument, now(), newId)
        : mergeJson(base?.value, here, there.value, ATOMIC[kind]);
    const updated = deepEqual(merged.value, there.value) ? there.revision : await remote.update(kind, key, merged.value, there.revision);
    if (updated === "conflict") return void report.deferred++;
    if (!(await local.replace(kind, key, here, merged.value))) {
      // Changed here again meanwhile. The cloud already has the merge, but this device does not:
      // the base stays where it was, so the next sync merges the new local value with the
      // cloud's merged one (moving the base would make the local value overwrite the merge).
      report.deferred++;
      return;
    }
    await local.setBase(kind, key, { revision: updated, value: merged.value });
    report.merged++;
    if (merged.conflicted) report.conflicts.push({ kind, key });
  }
}
