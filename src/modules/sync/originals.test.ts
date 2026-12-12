import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { openCatalog, type CatalogDb } from "@/modules/catalog/db";
import { addPhoto, createVirtualCopy, getOriginal, updatePhotos } from "@/modules/catalog/repository";
import type { Photo } from "@/modules/catalog/types";
import { idbOriginals, storeDownloadedOriginal } from "./idbOriginals";
import { syncOriginals, type OriginalsRemote } from "./originals";
import { signedInOnly } from "./signedIn";

/** The cloud's original storage in memory: photo rows, stored files and the plan's limit. */
class MemoryOriginals implements OriginalsRemote {
  readonly rows = new Set<string>();
  readonly files = new Map<string, Blob>();
  limit: number | null = null;
  failUpload?: string;
  failListing = false;

  async storage() {
    if (this.failListing) throw new Error("offline");
    return { limit: this.limit, used: [...this.files.values()].reduce((sum, f) => sum + f.size, 0) };
  }
  async states() {
    return new Map([...this.rows].map((id) => [id, this.files.has(id)]));
  }
  async upload(photoId: string, blob: Blob) {
    if (photoId === this.failUpload) throw new Error("upload refused");
    if (this.files.has(photoId)) return "exists" as const;
    this.files.set(photoId, blob);
    return "ok" as const;
  }
  async download(photoId: string) {
    return this.files.get(photoId) ?? null;
  }
  async orphans() {
    return [...this.files.keys()].filter((id) => !this.rows.has(id));
  }
  async remove(names: string[]) {
    for (const name of names) this.files.delete(name);
  }
}

let n = 0;
let db: CatalogDb;
let cloud: MemoryOriginals;

function photo(id: string, extra: Partial<Photo> = {}): Photo {
  return {
    id,
    fileName: `${id}.jpg`,
    kind: "jpeg",
    mimeType: "image/jpeg",
    fileSize: 1,
    hash: "f".repeat(64),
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
    ...extra,
  };
}

const bytes = (size: number) => new Blob([new Uint8Array(size)]);
const previews = { thumbnail: new Blob(["t"]), preview: new Blob(["p"]) };

/** A photo imported here (with its original) and synced (its row is in the cloud). */
async function imported(id: string, size = 10): Promise<void> {
  await addPhoto(db, photo(id), bytes(size), previews);
  cloud.rows.add(id);
}

beforeEach(async () => {
  db = await openCatalog(`originals-${++n}`);
  cloud = new MemoryOriginals();
});

describe("original upload", () => {
  it("uploads the originals the cloud has a photo row for and no file", async () => {
    await imported("p1", 10);
    await imported("p2", 20);
    await addPhoto(db, photo("p3"), bytes(5), previews); // not in the cloud (e.g. refused by the photo limit)
    await db.put("photos", photo("p4")); // received from another device: no original here
    cloud.rows.add("p4");
    expect(await syncOriginals(idbOriginals(db), cloud, { upload: true })).toEqual({
      uploaded: 2,
      bytes: 30,
      removed: 0,
      notUploaded: 0,
      planStoresNone: false,
      errors: [],
    });
    expect([...cloud.files.keys()].sort()).toEqual(["p1", "p2"]);
    expect(await syncOriginals(idbOriginals(db), cloud, { upload: true })).toMatchObject({ uploaded: 0, errors: [] });
  });

  it("uploads a master once, not its virtual copies, and nothing of photos left out of sync in the trash", async () => {
    await imported("p1");
    const copy = await createVirtualCopy(db, "p1");
    cloud.rows.add(copy.id);
    await imported("p2");
    await updatePhotos(db, ["p2"], () => ({ deletedAt: 1, cloudDeletedAt: 1 }));
    expect(await syncOriginals(idbOriginals(db), cloud, { upload: true })).toMatchObject({ uploaded: 1 });
    expect([...cloud.files.keys()]).toEqual(["p1"]);
  });

  it("uploads what fits the plan's storage and counts the rest", async () => {
    cloud.limit = 25;
    await imported("p1", 10);
    await imported("p2", 20);
    await imported("p3", 15);
    const report = await syncOriginals(idbOriginals(db), cloud, { upload: true });
    expect(report).toMatchObject({ uploaded: 2, bytes: 25, notUploaded: 1, errors: [] });
    expect([...cloud.files.keys()].sort()).toEqual(["p1", "p3"]);
  });

  it("uploads nothing on a plan without original storage, or when the user turned uploads off", async () => {
    await imported("p1");
    cloud.limit = 0;
    expect(await syncOriginals(idbOriginals(db), cloud, { upload: true })).toMatchObject({ uploaded: 0, planStoresNone: true });
    cloud.limit = null;
    expect(await syncOriginals(idbOriginals(db), cloud, { upload: false })).toMatchObject({ uploaded: 0, planStoresNone: false });
    expect(cloud.files.size).toBe(0);
  });

  it("deletes the stored files of photos deleted in the cloud, also with uploads off, before uploading", async () => {
    cloud.limit = 10;
    cloud.files.set("gone", bytes(10));
    await imported("p1", 10);
    expect(await syncOriginals(idbOriginals(db), cloud, { upload: true })).toMatchObject({ removed: 1, uploaded: 1, notUploaded: 0 });
    cloud.files.set("gone-too", bytes(1));
    expect(await syncOriginals(idbOriginals(db), cloud, { upload: false })).toMatchObject({ removed: 1 });
    expect([...cloud.files.keys()]).toEqual(["p1"]);
  });

  it("an original another device stored meanwhile is not counted as uploaded", async () => {
    await imported("p1");
    const states = cloud.states.bind(cloud);
    cloud.states = async () => {
      const out = await states();
      cloud.files.set("p1", bytes(10)); // stored by another device after the listing
      return out;
    };
    expect(await syncOriginals(idbOriginals(db), cloud, { upload: true })).toMatchObject({ uploaded: 0, errors: [] });
  });

  it("reports a photo that fails and uploads the others; a failed listing changes nothing", async () => {
    await imported("p1");
    await imported("p2");
    cloud.failUpload = "p1";
    expect(await syncOriginals(idbOriginals(db), cloud, { upload: true })).toMatchObject({ uploaded: 1, errors: [{ photoId: "p1", message: "upload refused" }] });
    cloud.failUpload = undefined;
    cloud.failListing = true;
    expect(await syncOriginals(idbOriginals(db), cloud, { upload: true })).toMatchObject({ uploaded: 0, errors: [{ photoId: "*", message: "offline" }] });
  });

  it("stops when the signed-in account changes during the upload", async () => {
    await imported("p1");
    await imported("p2");
    let signedIn = true;
    const upload = cloud.upload.bind(cloud);
    cloud.upload = async (...args) => {
      const result = await upload(...args);
      signedIn = false;
      return result;
    };
    const report = await syncOriginals(idbOriginals(db), signedInOnly<OriginalsRemote>(cloud, () => signedIn), { upload: true });
    expect(report).toMatchObject({ uploaded: 1, errors: [{ photoId: "*", message: "The signed-in account changed during the sync." }] });
    expect(cloud.files.size).toBe(1);
  });
});

describe("downloaded originals", () => {
  it("are stored for the photo, or for a virtual copy's master, without replacing one that is there", async () => {
    await db.put("photos", photo("p1"));
    const copy = photo("c1", { virtualCopyOf: "p1" });
    await db.put("photos", copy);
    expect(await (await storeDownloadedOriginal(db, copy, new Blob(["cloud"])))!.text()).toBe("cloud");
    expect(await (await getOriginal(db, photo("p1")))!.text()).toBe("cloud");
    expect((await db.get("originals", "p1"))!.fileName).toBe("p1.jpg");
    expect(await (await storeDownloadedOriginal(db, photo("p1"), new Blob(["later"])))!.text()).toBe("cloud");
    // The photo was deleted meanwhile: nothing is stored.
    expect(await storeDownloadedOriginal(db, photo("gone"), new Blob(["x"]))).toBeNull();
    expect(await db.get("originals", "gone")).toBeUndefined();
  });
});
