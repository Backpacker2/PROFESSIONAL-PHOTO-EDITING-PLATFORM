import { deepEqual } from "@/lib/deepEqual";
import type { LocalSide, SyncAccount, SyncBase } from "./engine";
import { SYNC_KINDS, type SyncKind } from "./tables";

/**
 * A device's catalog in memory, for tests of the sync engine (the app uses the IndexedDB side).
 * Values are copied in and out, like a real store.
 */
export class MemoryLocal implements LocalSide {
  readonly data = new Map<SyncKind, Map<string, unknown>>(SYNC_KINDS.map((k) => [k, new Map()]));
  private readonly syncBases = new Map<SyncKind, Map<string, SyncBase>>(SYNC_KINDS.map((k) => [k, new Map()]));
  private bound: SyncAccount | null = null;

  /** Called inside `replace` before it compares (tests simulate edits made during a sync). */
  beforeReplace?: (kind: SyncKind, key: string) => void;

  set(kind: SyncKind, key: string, value: unknown): void {
    this.data.get(kind)!.set(key, structuredClone(value));
  }

  get(kind: SyncKind, key: string): unknown {
    const v = this.data.get(kind)!.get(key);
    return v === undefined ? undefined : structuredClone(v);
  }

  delete(kind: SyncKind, key: string): void {
    this.data.get(kind)!.delete(key);
  }

  async list(kind: SyncKind) {
    return new Map([...this.data.get(kind)!].map(([k, v]) => [k, structuredClone(v)]));
  }

  async replace(kind: SyncKind, key: string, expected: unknown, next: unknown) {
    this.beforeReplace?.(kind, key);
    const store = this.data.get(kind)!;
    if (!deepEqual(store.get(key), expected)) return false;
    if (next === undefined) store.delete(key);
    else store.set(key, structuredClone(next));
    return true;
  }

  async bases(kind: SyncKind) {
    return new Map([...this.syncBases.get(kind)!].map(([k, v]) => [k, structuredClone(v)]));
  }

  async setBase(kind: SyncKind, key: string, base: SyncBase | null) {
    if (base) this.syncBases.get(kind)!.set(key, structuredClone(base));
    else this.syncBases.get(kind)!.delete(key);
  }

  async account() {
    return this.bound;
  }

  async resetFor(account: SyncAccount) {
    for (const bases of this.syncBases.values()) bases.clear();
    this.bound = { ...account };
  }
}
