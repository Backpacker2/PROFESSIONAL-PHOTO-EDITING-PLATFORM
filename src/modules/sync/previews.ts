/**
 * Moves photo previews (the thumbnail and the larger preview JPEG) through the cloud, so a photo
 * synced from another device shows in the library here. Previews show a photo with its edit; the
 * cloud remembers which edit (its `updatedAt`, 0 for the unedited photo) its copy shows:
 *
 * - this device uploads its previews when they show its current edit and the cloud's do not
 *   show what that edit shows;
 * - it downloads the cloud's when it has none, or when its own are out of date and the cloud's
 *   show its current edit (a device that cannot render them, e.g. without the original);
 * - preview files of photos deleted in the cloud are deleted.
 *
 * Runs after the records are synced, so both devices compare against the same edit.
 */

export interface PreviewFiles {
  thumbnail: Blob;
  preview: Blob;
}

/** One photo of this device, for the preview transfer. */
export interface LocalPreview {
  photoId: string;
  /** Which edit this device's previews show (0: unedited); null: it has none. */
  version: number | null;
  /** Whether this device's previews show its current edit. */
  current: boolean;
  /** Whether previews showing `version` would show this device's current edit. */
  shows(version: number): boolean;
}

export interface PreviewsLocal {
  /** Photos in this catalog that sync (not those left out of sync in the trash). */
  list(): Promise<LocalPreview[]>;
  read(photoId: string): Promise<PreviewFiles | null>;
  /** Stores downloaded previews if this device's are still at `expected`; false otherwise. */
  write(photoId: string, files: PreviewFiles, version: number, expected: number | null): Promise<boolean>;
}

export interface PreviewsRemote {
  /** Photo id → which edit the stored previews show. */
  versions(): Promise<Map<string, number>>;
  upload(photoId: string, files: PreviewFiles, version: number): Promise<void>;
  download(photoId: string): Promise<PreviewFiles | null>;
  /** Photos deleted in the cloud whose preview files are still stored. */
  orphans(): Promise<string[]>;
  remove(photoId: string): Promise<void>;
}

export interface PreviewsReport {
  uploaded: number;
  downloaded: number;
  removed: number;
  /** Per photo; photoId "*" when the transfer as a whole failed. */
  errors: Array<{ photoId: string; message: string }>;
}

/** The signed-in account changed during the transfer: it stops (see `signedInOnly`). */
export class AccountChangedError extends Error {
  constructor() {
    super("The signed-in account changed during the sync.");
    this.name = "AccountChangedError";
  }
}

/**
 * `remote` for as long as `stillSignedIn()`: once the signed-in account changed, every call
 * rejects, so nothing of one account is written to another's previews (see engine.syncAs).
 */
export function signedInOnly(remote: PreviewsRemote, stillSignedIn: () => boolean): PreviewsRemote {
  const check =
    <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
    (...args: A): Promise<R> =>
      stillSignedIn() ? call(...args) : Promise.reject(new AccountChangedError());
  return {
    versions: check(remote.versions.bind(remote)),
    upload: check(remote.upload.bind(remote)),
    download: check(remote.download.bind(remote)),
    orphans: check(remote.orphans.bind(remote)),
    remove: check(remote.remove.bind(remote)),
  };
}

export async function syncPreviews(local: PreviewsLocal, remote: PreviewsRemote): Promise<PreviewsReport> {
  const report: PreviewsReport = { uploaded: 0, downloaded: 0, removed: 0, errors: [] };
  const failed = (photoId: string, error: unknown) =>
    report.errors.push({ photoId, message: (error as Error).message || String(error) });
  let photos: LocalPreview[];
  let versions: Map<string, number>;
  try {
    [photos, versions] = await Promise.all([local.list(), remote.versions()]);
  } catch (error) {
    failed("*", error); // e.g. offline, or a project without the previews migration
    return report;
  }
  for (const photo of photos) {
    const there = versions.get(photo.photoId);
    try {
      // Versions are compared by what they show: previews of the unedited photo (0) and of an
      // edit reset to the defaults (its updatedAt) show the same thing.
      if (photo.version !== null && photo.current && (there === undefined || !photo.shows(there))) {
        const files = await local.read(photo.photoId);
        if (!files) continue; // deleted meanwhile
        await remote.upload(photo.photoId, files, photo.version);
        report.uploaded++;
      } else if (there !== undefined && there !== photo.version && (photo.version === null || (!photo.current && photo.shows(there)))) {
        const files = await remote.download(photo.photoId);
        if (files && (await local.write(photo.photoId, files, there, photo.version))) report.downloaded++;
      }
    } catch (error) {
      if (error instanceof AccountChangedError) {
        failed("*", error);
        return report;
      }
      failed(photo.photoId, error);
    }
  }
  let orphans: string[];
  try {
    orphans = await remote.orphans();
  } catch (error) {
    failed("*", error);
    return report;
  }
  for (const photoId of orphans) {
    try {
      await remote.remove(photoId);
      report.removed++;
    } catch (error) {
      failed(photoId, error);
    }
  }
  return report;
}
