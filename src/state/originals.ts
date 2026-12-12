import { getOriginal } from "@/modules/catalog/repository";
import type { Photo } from "@/modules/catalog/types";
import { storeDownloadedOriginal } from "@/modules/sync/idbOriginals";
import { getDb } from "./db";

/**
 * A photo's original file: from the catalog, or, when this device does not have it (a photo
 * synced from another device), downloaded from the cloud and kept in the catalog. The cloud
 * source is registered by the sync store when an account is signed in (see syncStore.init);
 * without one a missing original stays missing.
 */

/** Downloads the original of a photo (a virtual copy: its master's); null if the cloud has none. */
export type OriginalSource = (photo: Photo) => Promise<Blob | null>;

let source: OriginalSource | null = null;
const pending = new Map<string, Promise<Blob | undefined>>();

export function setOriginalSource(next: OriginalSource | null): void {
  source = next;
}

export async function loadOriginal(photo: Photo): Promise<Blob | undefined> {
  const db = await getDb();
  const here = await getOriginal(db, photo);
  if (here || !source) return here;
  // One download per file, however many callers ask for it at once.
  const id = photo.virtualCopyOf ?? photo.id;
  let download = pending.get(id);
  if (!download) {
    const from = source;
    download = (async () => {
      const blob = await from(photo);
      return blob ? ((await storeDownloadedOriginal(db, photo, blob)) ?? undefined) : undefined;
    })().finally(() => pending.delete(id));
    pending.set(id, download);
  }
  return download;
}
