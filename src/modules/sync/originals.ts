import { AccountChangedError } from "./signedIn";

/**
 * Original files in the cloud, on plans that store them (see supabase/migrations: the plan's
 * `storage_bytes`). Each sync uploads the originals this device has and the cloud does not, as
 * long as they fit the plan's limit, and deletes stored files of photos deleted in the cloud.
 * Another device downloads an original when it needs it (`fetchOriginal`), not in the sync:
 * originals are large.
 *
 * A virtual copy shares its master's original (catalog/repository.ts `originalIdOf`): only
 * masters are uploaded, and a copy is downloaded through its master.
 */

/** An original this device has, for the upload. */
export interface LocalOriginal {
  /** The photo whose file it is (a master, not a virtual copy). */
  photoId: string;
  size: number;
}

export interface OriginalsLocal {
  /** Originals this device has, of photos that sync (not those left out of sync in the trash). */
  list(): Promise<LocalOriginal[]>;
  read(photoId: string): Promise<{ blob: Blob; type: string } | null>;
}

export interface OriginalsRemote {
  /** The plan's limit for original files (null: unlimited) and the bytes stored. */
  storage(): Promise<{ limit: number | null; used: number }>;
  /** Photo id → whether its original is stored, for every photo row in the cloud. */
  states(): Promise<Map<string, boolean>>;
  /** Stores the original; "exists" when it was stored already (by another device). */
  upload(photoId: string, blob: Blob, type: string): Promise<"ok" | "exists">;
  download(photoId: string): Promise<Blob | null>;
  /** Stored files no photo row names any more (photos deleted in the cloud). */
  orphans(): Promise<string[]>;
  remove(names: string[]): Promise<void>;
}

export interface OriginalsReport {
  uploaded: number;
  /** Bytes uploaded. */
  bytes: number;
  removed: number;
  /** Originals not uploaded because the plan stores none or has no room left for them. */
  notUploaded: number;
  /** The plan stores no original files (nothing was uploaded). */
  planStoresNone: boolean;
  /** Per photo; photoId "*" when the transfer as a whole failed. */
  errors: Array<{ photoId: string; message: string }>;
}

export async function syncOriginals(local: OriginalsLocal, remote: OriginalsRemote, options: { upload: boolean }): Promise<OriginalsReport> {
  const report: OriginalsReport = { uploaded: 0, bytes: 0, removed: 0, notUploaded: 0, planStoresNone: false, errors: [] };
  const failed = (photoId: string, error: unknown) => report.errors.push({ photoId, message: (error as Error).message || String(error) });
  try {
    // Files of deleted photos first: they free room for the uploads.
    const orphans = await remote.orphans();
    if (orphans.length > 0) {
      await remote.remove(orphans);
      report.removed = orphans.length;
    }
    if (!options.upload) return report;
    const [{ limit, used }, states, mine] = await Promise.all([remote.storage(), remote.states(), local.list()]);
    if (limit === 0) {
      report.planStoresNone = true;
      return report;
    }
    let room = limit === null ? Infinity : limit - used;
    // Only photos the cloud has a row for (a photo the plan's photo limit refused has none).
    for (const original of mine) {
      if (states.get(original.photoId) !== false) continue;
      if (original.size > room) {
        report.notUploaded++;
        continue;
      }
      try {
        const file = await local.read(original.photoId);
        if (!file) continue; // deleted meanwhile
        if ((await remote.upload(original.photoId, file.blob, file.type)) === "ok") {
          report.uploaded++;
          report.bytes += file.blob.size;
        }
        room -= file.blob.size;
      } catch (error) {
        if (error instanceof AccountChangedError) throw error;
        failed(original.photoId, error);
      }
    }
  } catch (error) {
    failed("*", error);
  }
  return report;
}
