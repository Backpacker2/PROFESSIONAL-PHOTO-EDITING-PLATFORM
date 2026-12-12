import "fake-indexeddb/auto";
import { afterEach, describe, expect, it } from "vitest";
import { getOriginal } from "@/modules/catalog/repository";
import type { Photo } from "@/modules/catalog/types";
import { getDb } from "./db";
import { loadOriginal, setOriginalSource } from "./originals";

let n = 0;
const photo = (id: string): Photo => ({
  id,
  fileName: `${id}.jpg`,
  kind: "jpeg",
  mimeType: "image/jpeg",
  fileSize: 1,
  hash: "9".repeat(64),
  importedAt: 1,
  folder: "",
  metadata: {},
  width: 1,
  height: 1,
  rating: 0,
  flag: null,
  colorLabel: null,
  favorite: false,
  albumIds: [],
});

afterEach(() => setOriginalSource(null));

describe("loading an original", () => {
  it("downloads a missing original once, however many ask, and keeps it in the catalog", async () => {
    const p = photo(`o${++n}`);
    await (await getDb()).put("photos", p);
    let downloads = 0;
    setOriginalSource(async () => {
      downloads++;
      return new Blob(["from the cloud"]);
    });
    const [a, b] = await Promise.all([loadOriginal(p), loadOriginal(p)]);
    expect(await a!.text()).toBe("from the cloud");
    expect(await b!.text()).toBe("from the cloud");
    expect(downloads).toBe(1);
    expect(await (await getOriginal(await getDb(), p))!.text()).toBe("from the cloud");
    await loadOriginal(p);
    expect(downloads).toBe(1);
  });

  it("stays missing without a cloud source or when the cloud has none; a failed download can be retried", async () => {
    const p = photo(`o${++n}`);
    await (await getDb()).put("photos", p);
    expect(await loadOriginal(p)).toBeUndefined();
    setOriginalSource(async () => null);
    expect(await loadOriginal(p)).toBeUndefined();
    setOriginalSource(async () => {
      throw new Error("offline");
    });
    await expect(loadOriginal(p)).rejects.toThrow("offline");
    setOriginalSource(async () => new Blob(["now"]));
    expect(await (await loadOriginal(p))!.text()).toBe("now");
  });
});
