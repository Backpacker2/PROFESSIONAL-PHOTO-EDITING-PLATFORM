import type { SupabaseClient } from "@supabase/supabase-js";
import type { PreviewFiles, PreviewsRemote } from "./previews";

/**
 * The preview transfer's cloud side (see previews.ts): the JPEGs in the private "previews"
 * bucket at <user id>/<photo id>/thumbnail.jpg and preview.jpg, and in the table
 * `photo_previews` which edit they show. As the signed-in user `userId`; RLS and the bucket's
 * policies keep everything to the user's own photos.
 */

const BUCKET = "previews";
const TABLE = "photo_previews";
const NAMES = ["thumbnail", "preview"] as const;
const PAGE = 1000;

interface StorageFailure {
  message: string;
  status?: number;
  statusCode?: string;
}

/** Storage answers a missing object with 400 and statusCode "404" (or a plain 404). */
const missing = (error: StorageFailure) => error.status === 404 || error.statusCode === "404";

export function supabasePreviews(client: SupabaseClient, userId: string, pageSize = PAGE): PreviewsRemote {
  const bucket = () => client.storage.from(BUCKET);
  const pathOf = (photoId: string, name: (typeof NAMES)[number]) => `${userId}/${photoId}/${name}.jpg`;
  const fail = (what: string, error: { message: string }) => new Error(`${what}: ${error.message}`);

  return {
    async versions() {
      // Keyset pages that end only at an empty one (see supabaseRemote.revisions).
      const out = new Map<string, number>();
      let after: string | null = null;
      for (;;) {
        let query = client.from(TABLE).select("photo_id, rendered_from").order("photo_id").limit(pageSize);
        if (after !== null) query = query.gt("photo_id", after);
        const { data, error } = await query;
        if (error) throw fail("Listing previews", error);
        const rows = (data ?? []) as Array<{ photo_id: string; rendered_from: number }>;
        if (rows.length === 0) return out;
        for (const row of rows) out.set(row.photo_id, Number(row.rendered_from));
        after = rows[rows.length - 1].photo_id;
      }
    },

    async upload(photoId, files, version) {
      for (const name of NAMES) {
        // Stored as JPEG whatever type the blob carries (the bucket takes JPEG only).
        const body = new Blob([files[name]], { type: "image/jpeg" });
        const { error } = await bucket().upload(pathOf(photoId, name), body, { upsert: true, contentType: "image/jpeg" });
        if (error) throw fail(`Uploading the ${name}`, error);
      }
      // Written after the files: a row always names files that are there. Without user_id (it
      // defaults to the signed-in user): an upsert sets every column it sends, and the owner of
      // a row cannot change.
      const { error } = await client
        .from(TABLE)
        .upsert({ photo_id: photoId, rendered_from: version, updated_at: new Date().toISOString() }, { onConflict: "user_id,photo_id" });
      if (error) throw fail("Saving the preview version", error);
    },

    async download(photoId) {
      const out: Partial<PreviewFiles> = {};
      for (const name of NAMES) {
        const { data, error } = await bucket().download(pathOf(photoId, name));
        if (error) {
          if (missing(error as StorageFailure)) return null;
          throw fail(`Downloading the ${name}`, error);
        }
        out[name] = new Blob([data], { type: "image/jpeg" });
      }
      return out as PreviewFiles;
    },

    async orphans() {
      const { data, error } = await client.rpc("orphaned_previews");
      if (error) throw fail("Listing deleted photos' previews", error);
      return (data ?? []) as string[];
    },

    async remove(photoId) {
      const { error } = await bucket().remove(NAMES.map((name) => pathOf(photoId, name)));
      if (error) throw fail("Deleting previews", error);
      // Deleted after the files: a row is what finds them.
      const { error: rowError } = await client.from(TABLE).delete().eq("photo_id", photoId);
      if (rowError) throw fail("Deleting the preview version", rowError);
    },
  };
}
