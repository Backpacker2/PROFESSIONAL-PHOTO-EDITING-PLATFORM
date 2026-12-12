import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { openCatalog, type CatalogDb } from "@/modules/catalog/db";
import { addPhoto, getPreviews, putEdit, putPreviews, updatePhotos } from "@/modules/catalog/repository";
import type { Photo } from "@/modules/catalog/types";
import { commitEdit, createEditDocument, type EditDocument } from "@/modules/develop/editDocument";
import { cloneSettings } from "@/modules/develop/settings";
import { idbPreviews } from "./idbPreviews";
import { syncPreviews, type PreviewFiles, type PreviewsRemote } from "./previews";
import { signedInOnly } from "./signedIn";

/** The cloud's preview store in memory: files and the version each photo's files show. */
class MemoryPreviews implements PreviewsRemote {
  readonly files = new Map<string, PreviewFiles>();
  readonly rows = new Map<string, number>();
  readonly photos = new Set<string>();
  failUpload?: string;
  failListing = false;

  async versions() {
    if (this.failListing) throw new Error("offline");
    return new Map([...this.rows].filter(([id]) => this.photos.has(id)));
  }
  async upload(photoId: string, files: PreviewFiles, version: number) {
    if (photoId === this.failUpload) throw new Error("upload refused");
    this.files.set(photoId, files);
    this.rows.set(photoId, version);
  }
  async download(photoId: string) {
    return this.files.get(photoId) ?? null;
  }
  async orphans() {
    return [...this.rows.keys()].filter((id) => !this.photos.has(id));
  }
  async remove(photoId: string) {
    this.files.delete(photoId);
    this.rows.delete(photoId);
  }
}

let n = 0;
let a: CatalogDb;
let b: CatalogDb;
let cloud: MemoryPreviews;

function photo(id: string): Photo {
  return {
    id,
    fileName: `${id}.jpg`,
    kind: "jpeg",
    mimeType: "image/jpeg",
    fileSize: 1,
    hash: "d".repeat(64),
    importedAt: 1,
    folder: "",
    metadata: {},
    width: 10,
    height: 10,
    rating: 0,
    flag: null,
    colorLabel: null,
    favorite: false,
    albumIds: [],
  };
}

const jpeg = (label: string) => new Blob([label], { type: "image/jpeg" });
const files = (label: string) => ({ thumbnail: jpeg(`${label}-t`), preview: jpeg(`${label}-p`) });
const text = async (blob: Blob | undefined) => (blob ? await blob.text() : undefined);

/** A photo with its original and import previews (as imported on device A). */
async function imported(db: CatalogDb, id: string): Promise<void> {
  await addPhoto(db, photo(id), new Blob([new Uint8Array([1])]), files(`${id}-import`));
  cloud.photos.add(id);
}

/** The photo record without image (as received by sync on device B). */
async function received(db: CatalogDb, id: string): Promise<void> {
  await db.put("photos", photo(id));
}

function edited(id: string, exposure: number, updatedAt: number): EditDocument {
  const doc = createEditDocument(id, false);
  const settings = cloneSettings(doc.settings);
  settings.light.exposure = exposure;
  return { ...commitEdit(doc, settings, "Exposure"), updatedAt };
}

beforeEach(async () => {
  a = await openCatalog(`previews-a-${++n}`);
  b = await openCatalog(`previews-b-${n}`);
  cloud = new MemoryPreviews();
});

describe("preview transfer", () => {
  it("brings an imported photo's previews to a device that only has its record", async () => {
    await imported(a, "p1");
    expect(await syncPreviews(idbPreviews(a), cloud)).toMatchObject({ uploaded: 1, downloaded: 0 });
    expect(cloud.rows.get("p1")).toBe(0);
    await received(b, "p1");
    const stored: string[] = [];
    expect(await syncPreviews(idbPreviews(b, (id) => stored.push(id)), cloud)).toMatchObject({ uploaded: 0, downloaded: 1 });
    expect(stored).toEqual(["p1"]);
    expect(await text((await getPreviews(b, "p1"))?.thumbnail)).toBe("p1-import-t");
    expect((await getPreviews(b, "p1"))?.renderedFrom).toBeUndefined();
    // Nothing more to do on either device.
    for (const db of [a, b]) expect(await syncPreviews(idbPreviews(db), cloud)).toMatchObject({ uploaded: 0, downloaded: 0, errors: [] });
  });

  it("an edit's previews follow the edit to the other device", async () => {
    await imported(a, "p1");
    await received(b, "p1");
    await syncPreviews(idbPreviews(a), cloud);
    await syncPreviews(idbPreviews(b), cloud);
    // A edits and renders new previews; the edit reaches B through the record sync.
    const doc = edited("p1", 1, 5000);
    await putEdit(a, doc);
    await putPreviews(a, { photoId: "p1", ...files("p1-edit"), renderedFrom: 5000 });
    await putEdit(b, doc);
    expect(await syncPreviews(idbPreviews(a), cloud)).toMatchObject({ uploaded: 1 });
    expect(await syncPreviews(idbPreviews(b), cloud)).toMatchObject({ downloaded: 1 });
    expect(await text((await getPreviews(b, "p1"))?.preview)).toBe("p1-edit-p");
    expect((await getPreviews(b, "p1"))?.renderedFrom).toBe(5000);
  });

  it("keeps this device's previews when the cloud's show another edit, and uploads none that are out of date", async () => {
    await imported(a, "p1");
    await syncPreviews(idbPreviews(a), cloud); // cloud: unedited
    // A's edit is newer than its previews (not rendered yet): nothing to upload, nothing to take.
    await putEdit(a, edited("p1", 1, 5000));
    expect(await syncPreviews(idbPreviews(a), cloud)).toMatchObject({ uploaded: 0, downloaded: 0 });
    expect(cloud.rows.get("p1")).toBe(0);
    expect(await text((await getPreviews(a, "p1"))?.thumbnail)).toBe("p1-import-t");
  });

  it("a device without previews takes the cloud's even if they show another edit", async () => {
    await imported(a, "p1");
    await syncPreviews(idbPreviews(a), cloud);
    await received(b, "p1");
    await putEdit(b, edited("p1", 2, 7000));
    expect(await syncPreviews(idbPreviews(b), cloud)).toMatchObject({ downloaded: 1 });
    // Out of date there: Develop renders new ones when the photo is opened with its original.
    expect(await syncPreviews(idbPreviews(b), cloud)).toMatchObject({ uploaded: 0, downloaded: 0 });
  });

  it("does not overwrite previews rendered here during the transfer", async () => {
    await imported(a, "p1");
    await syncPreviews(idbPreviews(a), cloud);
    await received(b, "p1");
    const local = idbPreviews(b);
    const racing = {
      ...local,
      async write(...args: Parameters<typeof local.write>) {
        await putPreviews(b, { photoId: "p1", ...files("p1-rendered-here"), renderedFrom: 9000 });
        return local.write(...args);
      },
    };
    expect(await syncPreviews(racing, cloud)).toMatchObject({ downloaded: 0, errors: [] });
    expect(await text((await getPreviews(b, "p1"))?.thumbnail)).toBe("p1-rendered-here-t");
  });

  it("leaves photos deleted in the cloud alone here and deletes the cloud's files of deleted photos", async () => {
    await imported(a, "p1");
    await imported(a, "p2");
    await syncPreviews(idbPreviews(a), cloud);
    // p1 is gone from the cloud (deleted on another device); here it waits in the trash.
    cloud.photos.delete("p1");
    await updatePhotos(a, ["p1"], () => ({ deletedAt: 1, cloudDeletedAt: 1 }));
    expect(await syncPreviews(idbPreviews(a), cloud)).toMatchObject({ uploaded: 0, removed: 1 });
    expect(cloud.files.has("p1")).toBe(false);
    expect(cloud.files.has("p2")).toBe(true);
  });

  it("reports a photo that fails and transfers the others", async () => {
    await imported(a, "p1");
    await imported(a, "p2");
    cloud.failUpload = "p1";
    const report = await syncPreviews(idbPreviews(a), cloud);
    expect(report.uploaded).toBe(1);
    expect(report.errors).toEqual([{ photoId: "p1", message: "upload refused" }]);
  });

  it("reports a cloud that cannot list its previews and changes nothing", async () => {
    await imported(a, "p1");
    cloud.failListing = true;
    expect(await syncPreviews(idbPreviews(a), cloud)).toEqual({ uploaded: 0, downloaded: 0, removed: 0, errors: [{ photoId: "*", message: "offline" }] });
    expect(cloud.files.size).toBe(0);
  });

  it("stops when the signed-in account changes during the transfer", async () => {
    await imported(a, "p1");
    await imported(a, "p2");
    let signedIn = true;
    const upload = cloud.upload.bind(cloud);
    cloud.upload = async (...args) => {
      await upload(...args);
      signedIn = false; // signed out (or in as someone else) after the first upload
    };
    const report = await syncPreviews(idbPreviews(a), signedInOnly<PreviewsRemote>(cloud, () => signedIn));
    expect(report.uploaded).toBe(1);
    expect(report.errors).toEqual([{ photoId: "*", message: "The signed-in account changed during the sync." }]);
    expect(cloud.files.size).toBe(1);
  });

  it("out-of-date previews here are replaced only by previews of this device's edit", async () => {
    await imported(a, "p1");
    await received(b, "p1");
    await putPreviews(b, { photoId: "p1", ...files("p1-old-b") }); // unedited, as imported
    // B's edit is newer than its previews; the cloud's show another edit (A's).
    await putEdit(a, edited("p1", 1, 5000));
    await putPreviews(a, { photoId: "p1", ...files("p1-edit-a"), renderedFrom: 5000 });
    await syncPreviews(idbPreviews(a), cloud);
    await putEdit(b, edited("p1", 3, 6000));
    expect(await syncPreviews(idbPreviews(b), cloud)).toMatchObject({ uploaded: 0, downloaded: 0 });
    expect(await text((await getPreviews(b, "p1"))?.thumbnail)).toBe("p1-old-b-t");
  });

  it("previews rendered from an edit reset to the defaults and the import previews do not replace each other", async () => {
    await imported(a, "p1");
    await received(b, "p1");
    await putPreviews(b, { photoId: "p1", ...files("p1-import-b") }); // unedited
    const reset = { ...createEditDocument("p1", false), updatedAt: 8000 };
    await putEdit(a, reset);
    await putEdit(b, reset);
    await putPreviews(a, { photoId: "p1", ...files("p1-reset-a"), renderedFrom: 8000 });
    await syncPreviews(idbPreviews(a), cloud);
    await syncPreviews(idbPreviews(b), cloud);
    for (let round = 0; round < 2; round++) {
      expect(await syncPreviews(idbPreviews(a), cloud)).toMatchObject({ uploaded: 0, downloaded: 0 });
      expect(await syncPreviews(idbPreviews(b), cloud)).toMatchObject({ uploaded: 0, downloaded: 0 });
    }
  });

  it("an edit reset to the defaults takes the cloud's previews of the unedited photo", async () => {
    await imported(a, "p1");
    await syncPreviews(idbPreviews(a), cloud); // cloud: unedited (0)
    await received(b, "p1");
    await putPreviews(b, { photoId: "p1", ...files("p1-edit-b"), renderedFrom: 5000 });
    // B's edit was reset: unedited now, so its previews of edit 5000 are out of date.
    await putEdit(b, { ...createEditDocument("p1", false), updatedAt: 8000 });
    expect(await syncPreviews(idbPreviews(b), cloud)).toMatchObject({ downloaded: 1 });
    expect(await text((await getPreviews(b, "p1"))?.thumbnail)).toBe("p1-import-t");
  });
});
