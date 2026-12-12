import type { RemoteSide } from "@/modules/sync/engine";
import { TABLES, type SyncKind } from "@/modules/sync/tables";
import type { TestDb } from "./db";

/**
 * The sync engine's cloud side on the real schema in PGlite, as the signed-in user `uid`: the
 * same reads and conditional writes the Supabase adapter makes through the API, so the engine
 * is tested against the schema's RLS, triggers and revisions.
 */
export function pgliteRemote(t: TestDb, uid: string): RemoteSide {
  const spec = (kind: SyncKind) => TABLES[kind];
  return {
    async revisions(kind) {
      const { table, keyColumn } = spec(kind);
      const { rows } = await t.asUser<{ key: string; revision: number }>(uid, `select ${keyColumn} as key, revision::int as revision from public.${table}`);
      return new Map(rows.map((r) => [r.key, r.revision]));
    },
    async fetch(kind, keys) {
      const { table, keyColumn, valueColumn } = spec(kind);
      const { rows } = await t.asUser<{ key: string; revision: number; value: unknown }>(
        uid,
        `select ${keyColumn} as key, revision::int as revision, ${valueColumn} as value from public.${table} where ${keyColumn} = any($1)`,
        [keys],
      );
      return new Map(rows.map((r) => [r.key, { revision: r.revision, value: r.value }]));
    },
    async insert(kind, key, value) {
      const { table, keyColumn, valueColumn, columns } = spec(kind);
      const extra = columns?.(value) ?? {};
      const names = [keyColumn, valueColumn, ...Object.keys(extra)];
      const params = [key, value, ...Object.values(extra)];
      const { rows } = await t.asUser<{ revision: number }>(
        uid,
        `insert into public.${table} (${names.join(", ")}) values (${names.map((_, i) => `$${i + 1}`).join(", ")})
         on conflict do nothing returning revision::int as revision`,
        params,
      );
      return rows.length === 0 ? "exists" : rows[0].revision;
    },
    async update(kind, key, value, expected) {
      const { table, keyColumn, valueColumn, columns } = spec(kind);
      const extra = columns?.(value) ?? {};
      const sets = [valueColumn, ...Object.keys(extra)].map((name, i) => `${name} = $${i + 3}`);
      const { rows } = await t.asUser<{ revision: number }>(
        uid,
        `update public.${table} set ${sets.join(", ")} where ${keyColumn} = $1 and revision = $2 returning revision::int as revision`,
        [key, expected, value, ...Object.values(extra)],
      );
      return rows.length === 0 ? "conflict" : rows[0].revision;
    },
    async remove(kind, key, expected) {
      const { table, keyColumn } = spec(kind);
      const { affectedRows } = await t.asUser(uid, `delete from public.${table} where ${keyColumn} = $1 and revision = $2`, [key, expected]);
      return affectedRows ? "ok" : "conflict";
    },
  };
}
