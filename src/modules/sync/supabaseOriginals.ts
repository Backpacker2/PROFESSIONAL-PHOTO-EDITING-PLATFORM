import type { SupabaseClient } from "@supabase/supabase-js";
import type { OriginalsRemote } from "./originals";

/**
 * The originals' cloud side (see originals.ts): files in the private "originals" bucket at
 * <user id>/<photo id>, which the bucket's policy accepts once the photo row's `original_path`
 * names them; the database functions of 20261214000000_originals.sql say what is stored. As the
 * signed-in user `userId`.
 */

const BUCKET = "originals";
const PAGE = 1000;
/** Files per delete request. */
const REMOVE_CHUNK = 100;

interface StorageFailure {
  message: string;
  status?: number;
  statusCode?: string;
}

/** Storage answers with 400 and the real status in `statusCode`, or with the status itself. */
const is = (status: number) => (error: StorageFailure) => error.status === status || error.statusCode === String(status);
const missing = is(404);
const duplicate = is(409);

export function supabaseOriginals(client: SupabaseClient, userId: string, pageSize = PAGE): OriginalsRemote {
  const bucket = () => client.storage.from(BUCKET);
  const pathOf = (photoId: string) => `${userId}/${photoId}`;
  const fail = (what: string, error: { message: string }) => new Error(`${what}: ${error.message}`);

  /** All rows of a database function, in keyset pages by `key` that end only at an empty one. */
  async function all<T extends Record<string, unknown>>(fn: string, key: keyof T & string, columns: string, what: string): Promise<T[]> {
    const out: T[] = [];
    let after: string | null = null;
    for (;;) {
      let query = client.rpc(fn).select(columns).order(key).limit(pageSize);
      if (after !== null) query = query.gt(key, after);
      const { data, error } = await query;
      if (error) throw fail(what, error);
      const rows = (data ?? []) as unknown as T[];
      if (rows.length === 0) return out;
      out.push(...rows);
      after = String(rows[rows.length - 1][key]);
    }
  }

  return {
    async storage() {
      const { data, error } = await client.rpc("original_storage");
      if (error) throw fail("Reading the plan's storage", error);
      const row = ((data ?? []) as Array<{ limit_bytes: number | null; used_bytes: number }>)[0];
      if (!row) throw new Error("Reading the plan's storage: no answer.");
      return { limit: row.limit_bytes === null ? null : Number(row.limit_bytes), used: Number(row.used_bytes) };
    },

    async states() {
      const rows = await all<{ photo_id: string; stored: boolean }>("original_states", "photo_id", "photo_id, stored", "Listing stored originals");
      return new Map(rows.map((r) => [r.photo_id, r.stored]));
    },

    async upload(photoId, blob, type) {
      // The bucket takes a file only where the photo row says it goes. Setting the path does not
      // change the row's revision (see the migration).
      const { error } = await client.from("photos").update({ original_path: pathOf(photoId) }).eq("id", photoId).is("original_path", null);
      if (error) throw fail("Preparing the upload", error);
      const { error: uploadError } = await bucket().upload(pathOf(photoId), blob, { upsert: false, contentType: type });
      if (!uploadError) return "ok";
      if (duplicate(uploadError as StorageFailure)) return "exists";
      throw fail("Uploading the original", uploadError);
    },

    async download(photoId) {
      const { data, error } = await bucket().download(pathOf(photoId));
      if (error) {
        if (missing(error as StorageFailure)) return null;
        throw fail("Downloading the original", error);
      }
      return data;
    },

    async orphans() {
      const rows = await all<{ name: string }>("orphaned_originals", "name", "name", "Listing deleted photos' originals");
      return rows.map((r) => r.name);
    },

    async remove(names) {
      for (let i = 0; i < names.length; i += REMOVE_CHUNK) {
        const { error } = await bucket().remove(names.slice(i, i + REMOVE_CHUNK));
        if (error) throw fail("Deleting originals", error);
      }
    },
  };
}
