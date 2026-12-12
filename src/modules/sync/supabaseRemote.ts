import type { SupabaseClient } from "@supabase/supabase-js";
import type { RemoteSide } from "./engine";
import { TABLES, type SyncKind } from "./tables";

/**
 * The sync engine's cloud side through Supabase's API (PostgREST), as the signed-in user. Every
 * write is conditional on the revision the engine expects (see engine.ts); RLS on the tables
 * limits everything to the user's own rows.
 */

/** Rows asked for per request when listing (Supabase returns at most its `max_rows`, 1000 by default). */
const PAGE = 1000;
/**
 * Keys per request when fetching records: keeps the URL short and a response's size bounded.
 * The schema caps each record's stored (compressed) size: photos 256 KiB, edit documents
 * 8 MiB; as JSON text an edit document can be several times that, so edits go 10 at a time.
 */
const FETCH_CHUNK = 100;
export const FETCH_CHUNK_EDITS = 10;

/** Postgres' unique-violation code: a record with this key exists already. */
const UNIQUE_VIOLATION = "23505";

interface Row {
  key: string;
  revision: number;
  value?: unknown;
}

export function supabaseRemote(client: SupabaseClient, pageSize = PAGE): RemoteSide {
  const spec = (kind: SyncKind) => TABLES[kind];
  const fail = (what: string, error: { message: string }) => new Error(`${what}: ${error.message}`);

  return {
    async revisions(kind) {
      const { table, keyColumn } = spec(kind);
      const out = new Map<string, number>();
      // Page through everything: the engine treats a missing record as deleted in the cloud, so
      // the listing must be complete. Pages follow the key (not an offset), so rows deleted by
      // another device meanwhile cannot shift a page past rows that remain; and the listing ends
      // only at an empty page, so a server that returns fewer rows than asked cannot cut it short.
      let after: string | null = null;
      for (;;) {
        let query = client.from(table).select(`key:${keyColumn}, revision`).order(keyColumn).limit(pageSize);
        if (after !== null) query = query.gt(keyColumn, after);
        const { data, error } = await query;
        if (error) throw fail(`Listing ${table}`, error);
        const rows = (data ?? []) as unknown as Row[];
        if (rows.length === 0) return out;
        for (const row of rows) out.set(row.key, Number(row.revision));
        after = rows[rows.length - 1].key;
      }
    },

    async fetch(kind, keys) {
      const { table, keyColumn, valueColumn } = spec(kind);
      const out = new Map<string, { revision: number; value: unknown }>();
      // A server may return fewer rows than asked (its `max_rows`), so keys a response left out
      // are asked for again; a request that returns nothing means the rest were deleted.
      let pending = keys;
      while (pending.length > 0) {
        const ask = pending.slice(0, kind === "edits" ? FETCH_CHUNK_EDITS : FETCH_CHUNK);
        const { data, error } = await client.from(table).select(`key:${keyColumn}, revision, value:${valueColumn}`).in(keyColumn, ask);
        if (error) throw fail(`Reading ${table}`, error);
        const rows = (data ?? []) as unknown as Row[];
        for (const row of rows) out.set(row.key, { revision: Number(row.revision), value: row.value });
        const rest = pending.slice(ask.length);
        pending = rows.length === 0 ? rest : [...ask.filter((key) => !out.has(key)), ...rest];
      }
      return out;
    },

    async insert(kind, key, value) {
      const { table, keyColumn, valueColumn, columns } = spec(kind);
      const { data, error } = await client
        .from(table)
        .insert({ [keyColumn]: key, [valueColumn]: value, ...columns?.(value) })
        .select("revision")
        .single();
      if (error) {
        if (error.code === UNIQUE_VIOLATION) return "exists";
        throw fail(`Saving to ${table}`, error);
      }
      return Number((data as { revision: number }).revision);
    },

    async update(kind, key, value, expected) {
      const { table, keyColumn, valueColumn, columns } = spec(kind);
      const { data, error } = await client
        .from(table)
        .update({ [valueColumn]: value, ...columns?.(value) })
        .eq(keyColumn, key)
        .eq("revision", expected)
        .select("revision");
      if (error) throw fail(`Saving to ${table}`, error);
      const rows = (data ?? []) as Array<{ revision: number }>;
      return rows.length === 0 ? "conflict" : Number(rows[0].revision);
    },

    async remove(kind, key, expected) {
      const { table, keyColumn } = spec(kind);
      const { data, error } = await client.from(table).delete().eq(keyColumn, key).eq("revision", expected).select(keyColumn);
      if (error) throw fail(`Deleting from ${table}`, error);
      return (data ?? []).length === 0 ? "conflict" : "ok";
    },
  };
}
