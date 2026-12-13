import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { createId } from "@/lib/id";
import { addSnapshot, canRedo, commitEdit, createEditDocument, goToHistory, MAX_HISTORY, redo, restoreSnapshot, undo } from "@/modules/develop/editDocument";
import { openCatalog, type CatalogDb } from "./db";
import { cameraNames, collapseStacks, dateRuleDay, dateRuleValue, formatShutter, lensNames, matchesFilter, matchesSmartCollection, parseShutter, sortPhotos } from "./query";
import {
  addPhoto,
  addToAlbum,
  createVirtualCopy,
  deleteAlbum,
  deletePhotosPermanently,
  duplicatePhoto,
  findByHash,
  getEdit,
  getOriginal,
  listPhotos,
  restorePhotos,
  saveAlbum,
  savePreset,
  stackPhotos,
  trashPhotos,
} from "./repository";
import type { Photo } from "./types";

function photo(partial: Partial<Photo> = {}): Photo {
  return {
    id: createId(),
    fileName: "IMG_0001.CR3",
    kind: "raw",
    rawFormat: "cr3",
    mimeType: "image/x-canon-cr3",
    fileSize: 1000,
    hash: "abc",
    importedAt: 1000,
    folder: "2024/Holiday",
    metadata: { make: "Canon", model: "Canon EOS R5", lens: "RF24-70mm F2.8 L IS USM", iso: 400, aperture: 2.8, shutter: 1 / 250, focalLength: 50, captureDate: 5000 },
    width: 8192,
    height: 5464,
    rating: 0,
    flag: null,
    colorLabel: null,
    favorite: false,
    albumIds: [],
    ...partial,
  };
}

const blob = () => new Blob([new Uint8Array([1, 2, 3])]);
const previews = () => ({ thumbnail: blob(), preview: blob() });

let db: CatalogDb;
beforeEach(async () => {
  db = await openCatalog(`test-${createId()}`);
});

describe("catalog repository", () => {
  it("stores photos with originals, previews and a default edit", async () => {
    const p = photo();
    await addPhoto(db, p, blob(), previews());
    expect(await listPhotos(db)).toHaveLength(1);
    expect(await getOriginal(db, p)).toBeDefined();
    const edit = await getEdit(db, p.id);
    expect(edit?.settings.detail.sharpening.amount).toBe(40); // RAW defaults
    expect(await findByHash(db, "abc")).toHaveLength(1);
  });

  it("trashes, restores and permanently deletes", async () => {
    const p = photo();
    await addPhoto(db, p, blob(), previews());
    await trashPhotos(db, [p.id]);
    expect((await listPhotos(db))[0].deletedAt).toBeDefined();
    await restorePhotos(db, [p.id]);
    expect((await listPhotos(db))[0].deletedAt).toBeUndefined();
    await deletePhotosPermanently(db, [p.id]);
    expect(await listPhotos(db)).toHaveLength(0);
  });

  it("keeps the shared original while a virtual copy still uses it", async () => {
    const p = photo();
    await addPhoto(db, p, blob(), previews());
    const copy = await createVirtualCopy(db, p.id);
    expect(copy.virtualCopyOf).toBe(p.id);
    expect(copy.copyName).toBe("Copy 1");
    await deletePhotosPermanently(db, [p.id]);
    expect(await getOriginal(db, copy)).toBeDefined();
    await deletePhotosPermanently(db, [copy.id]);
    expect(await db.get("originals", p.id)).toBeUndefined();
  });

  it("duplicates a photo as an independent entry", async () => {
    const p = photo();
    await addPhoto(db, p, blob(), previews());
    const dup = await duplicatePhoto(db, p.id);
    expect(dup.fileName).toBe("IMG_0001-copy.CR3");
    expect(await getOriginal(db, dup)).toBeDefined();
  });

  it("removes album membership when an album is deleted", async () => {
    const p = photo();
    await addPhoto(db, p, blob(), previews());
    await saveAlbum(db, { id: "a1", name: "Best", kind: "album", createdAt: 0 });
    await addToAlbum(db, "a1", [p.id]);
    expect((await listPhotos(db))[0].albumIds).toEqual(["a1"]);
    await deleteAlbum(db, "a1");
    expect((await listPhotos(db))[0].albumIds).toEqual([]);
  });

  it("stacks photos and shows only the cover", async () => {
    const a = photo({ fileName: "a.jpg" });
    const b = photo({ fileName: "b.jpg" });
    await addPhoto(db, a, blob(), previews());
    await addPhoto(db, b, blob(), previews());
    await stackPhotos(db, [b.id, a.id]);
    const visible = collapseStacks(await listPhotos(db));
    expect(visible.map((p) => p.fileName)).toEqual(["b.jpg"]);
  });
});

describe("catalog edge cases", () => {
  it("creates virtual copies and duplicates outside the trash", async () => {
    const p = photo({ deletedAt: 123 });
    await addPhoto(db, p, blob(), previews());
    const vc = await createVirtualCopy(db, p.id);
    const dup = await duplicatePhoto(db, p.id);
    expect(vc.deletedAt).toBeUndefined();
    expect(dup.deletedAt).toBeUndefined();
  });

  it("never loses the shared original when a copy and a delete race", async () => {
    const p = photo();
    await addPhoto(db, p, blob(), previews());
    const copying = createVirtualCopy(db, p.id);
    const deleting = deletePhotosPermanently(db, [p.id]);
    const [copy] = await Promise.all([copying, deleting]);
    expect(await getOriginal(db, copy)).toBeDefined();
  });

  it("replaces a preset's original file without leaving the old one behind", async () => {
    const preset = {
      id: "p1",
      name: "P",
      group: "Imported",
      category: "Imported" as const,
      favorite: false,
      createdAt: 0,
      updatedAt: 0,
      supportsAmount: true,
      settings: {},
      adaptive: {},
      source: { format: "xmp" as const, fileName: "p.xmp" },
    };
    await savePreset(db, preset, { fileName: "p.xmp", bytes: new Uint8Array([1]) });
    const first = (await db.get("presets", "p1"))!;
    await savePreset(db, first, { fileName: "p.xmp", bytes: new Uint8Array([2]) });
    expect(await db.count("presetFiles")).toBe(1);
    // Saving without a file, from a copy that lost the link, keeps the stored file.
    await savePreset(db, { ...first, name: "Renamed", source: { format: "xmp", fileName: "p.xmp" } });
    expect((await db.get("presets", "p1"))?.source?.originalFileId).toBeDefined();
  });
});

describe("filtering and sorting", () => {
  const photos = [
    photo({ fileName: "a.jpg", kind: "jpeg", rating: 5, flag: "pick", metadata: { iso: 100, aperture: 1.8, captureDate: 3 } }),
    photo({ fileName: "b.cr3", rating: 2, metadata: { make: "Canon", model: "EOS R6", iso: 6400, aperture: 4, captureDate: 1 } }),
    photo({ fileName: "c.arw", kind: "raw", rating: 3, colorLabel: "red", metadata: { make: "SONY", model: "ILCE-7M4", lens: "FE 85mm F1.8", iso: 800, captureDate: 2 } }),
    photo({ fileName: "d.jpg", kind: "jpeg", deletedAt: 1 }),
  ];

  it("filters by rating, flags, kind, camera, ISO, lens and text", () => {
    const names = (f: Parameters<typeof matchesFilter>[1]) => photos.filter((p) => matchesFilter(p, f)).map((p) => p.fileName);
    expect(names({})).toEqual(["a.jpg", "b.cr3", "c.arw"]);
    expect(names({ minRating: 3 })).toEqual(["a.jpg", "c.arw"]);
    expect(names({ flag: "pick" })).toEqual(["a.jpg"]);
    expect(names({ kinds: ["raw"] })).toEqual(["b.cr3", "c.arw"]);
    expect(names({ camera: "sony ilce-7m4" })).toEqual(["c.arw"]);
    expect(names({ camera: "ilce-7m4" })).toEqual([]); // the whole name, not a part of it
    expect(names({ isoMin: 500, isoMax: 1000 })).toEqual(["c.arw"]);
    expect(names({ text: "85mm sony" })).toEqual(["c.arw"]);
    expect(names({ colorLabel: "red" })).toEqual(["c.arw"]);
    expect(names({ trash: true })).toEqual(["d.jpg"]);
  });

  it("filters by lens name exactly and by ISO, aperture, shutter speed and focal length ranges, ends included", () => {
    const shots = [
      photo({ fileName: "wide.jpg", metadata: { lens: "Wide 16-35mm", iso: 100, aperture: 8, shutter: 1 / 500, focalLength: 16 } }),
      // 1/3 s as some tools store it: a rounded decimal.
      photo({ fileName: "wide2.jpg", metadata: { lens: "Wide 16-35mm II", iso: 400, aperture: 4, shutter: 0.3333333, focalLength: 35 } }),
      photo({ fileName: "tele.jpg", metadata: { lens: "tele 70-200MM", iso: 3200, aperture: 2.8, shutter: 1 / 60, focalLength: 200 } }),
      photo({ fileName: "night.jpg", metadata: { iso: 12800, aperture: 1.4, shutter: 2 } }),
      photo({ fileName: "gone.jpg", metadata: { lens: "Fisheye 8mm" }, deletedAt: 1 }),
    ];
    const names = (f: Parameters<typeof matchesFilter>[1]) => shots.filter((p) => matchesFilter(p, f)).map((p) => p.fileName);
    expect(lensNames(shots)).toEqual(["tele 70-200MM", "Wide 16-35mm", "Wide 16-35mm II"]);
    expect(names({ lens: "wide 16-35mm" })).toEqual(["wide.jpg"]); // the whole name, any case
    expect(names({ lens: "Tele 70-200mm" })).toEqual(["tele.jpg"]);
    expect(names({ isoMin: 400, isoMax: 3200 })).toEqual(["wide2.jpg", "tele.jpg"]);
    expect(names({ apertureMax: 2.8 })).toEqual(["tele.jpg", "night.jpg"]);
    // Typed shutter speeds match stored fractions at the ends.
    expect(names({ shutterMin: parseShutter("1/500"), shutterMax: parseShutter("1/3") })).toEqual(["wide.jpg", "wide2.jpg", "tele.jpg"]);
    expect(names({ shutterMin: parseShutter("1/60") })).toEqual(["wide2.jpg", "tele.jpg", "night.jpg"]);
    expect(names({ shutterMin: parseShutter("1/3") })).toEqual(["wide2.jpg", "night.jpg"]);
    // Smart collection rules compare shutter speeds the same way.
    const rule = (op: "eq" | "neq" | "gte" | "lte") => shots.filter((p) => matchesSmartCollection(p, [{ field: "shutter", op, value: parseShutter("1/3")! }], "all")).map((p) => p.fileName);
    expect(rule("gte")).toEqual(["wide2.jpg", "night.jpg"]);
    expect(rule("lte")).toEqual(["wide.jpg", "wide2.jpg", "tele.jpg"]);
    expect(rule("eq")).toEqual(["wide2.jpg"]);
    expect(rule("neq")).toEqual(["wide.jpg", "tele.jpg", "night.jpg"]);
    // Photos without the value are left out of a range.
    expect(names({ focalMin: 30 })).toEqual(["wide2.jpg", "tele.jpg"]);
    expect(names({ focalMax: 1000 })).toEqual(["wide.jpg", "wide2.jpg", "tele.jpg"]);
  });

  it("filters by camera name exactly and by capture day, both days included", () => {
    // A time zone far from UTC, so a real instant and the wall-clock encoding differ in date.
    const zone = process.env.TZ;
    process.env.TZ = "Pacific/Kiritimati"; // UTC+14
    try {
      filtersByCameraAndDay();
    } finally {
      process.env.TZ = zone;
      if (zone === undefined) delete process.env.TZ;
    }
  });
  function filtersByCameraAndDay() {
    const day = (d: string, h = 0) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)), h);
    const shots = [
      photo({ fileName: "1.cr2", metadata: { make: "Canon", model: "Canon EOS 5D", captureDate: day("2024-06-15", 23) } }),
      photo({ fileName: "2.cr2", metadata: { make: "Canon", model: "Canon EOS 5D Mark II", captureDate: day("2024-06-16") } }),
      photo({ fileName: "3.cr2", metadata: { make: "Canon", model: "Canon EOS 5D", captureDate: day("2024-06-17", 23) + 59 * 60_000 } }),
      photo({ fileName: "4.cr2", metadata: { make: "Canon", model: "Canon EOS 5D", captureDate: day("2024-06-18") } }),
      photo({ fileName: "5.jpg", metadata: {}, importedAt: new Date(2024, 5, 16, 0, 30).getTime() }),
      photo({ fileName: "6.cr2", metadata: { make: "NIKON CORPORATION", model: "NIKON D850" }, deletedAt: 1 }),
    ];
    const names = (f: Parameters<typeof matchesFilter>[1]) => shots.filter((p) => matchesFilter(p, f)).map((p) => p.fileName);
    expect(cameraNames(shots)).toEqual(["Canon EOS 5D", "Canon EOS 5D Mark II"]);
    expect(names({ camera: "Canon EOS 5D" })).toEqual(["1.cr2", "3.cr2", "4.cr2"]);
    const from = dateRuleValue("2024-06-16", "gte");
    const to = dateRuleValue("2024-06-17", "lte");
    // 5.jpg has no capture date: its import counts, as the local time (00:30 on the 16th; as an
    // instant it is still the 15th in UTC).
    expect(names({ dateFrom: from, dateTo: to })).toEqual(["2.cr2", "3.cr2", "5.jpg"]);
    expect(names({ dateFrom: from })).toEqual(["2.cr2", "3.cr2", "4.cr2", "5.jpg"]);
    expect(names({ dateTo: to, camera: "canon eos 5d" })).toEqual(["1.cr2", "3.cr2"]);
  }

  it("sorts by capture date and rating", () => {
    expect(sortPhotos(photos.slice(0, 3), "captureDate").map((p) => p.fileName)).toEqual(["b.cr3", "c.arw", "a.jpg"]);
    expect(sortPhotos(photos.slice(0, 3), "rating", true).map((p) => p.fileName)).toEqual(["a.jpg", "c.arw", "b.cr3"]);
  });

  it("evaluates smart collection rules", () => {
    const rules = [
      { field: "rating" as const, op: "gte" as const, value: 3 },
      { field: "kind" as const, op: "eq" as const, value: "raw" },
    ];
    expect(photos.filter((p) => matchesSmartCollection(p, rules, "all")).map((p) => p.fileName)).toEqual(["c.arw"]);
    expect(photos.filter((p) => matchesSmartCollection(p, rules, "any")).map((p) => p.fileName)).toEqual(["a.jpg", "b.cr3", "c.arw"]);
  });

  it("formats shutter speeds and reads them back", () => {
    expect(formatShutter(1 / 250)).toBe("1/250");
    expect(formatShutter(2)).toBe('2"');
    expect(parseShutter("1/250")).toBe(1 / 250);
    expect(parseShutter(" 1 / 250 s")).toBe(1 / 250);
    expect(parseShutter('2"')).toBe(2);
    expect(parseShutter("0.5")).toBe(0.5);
    expect(parseShutter("2s")).toBe(2);
    for (const bad of ["", "fast", "1/0", "0", "-1/250", "1/250/2"]) expect(parseShutter(bad)).toBeUndefined();
  });

  it("matches capture-date rules by calendar day, the day itself included", () => {
    const at = (iso: string) => photo({ fileName: iso, metadata: { captureDate: Date.parse(`${iso}Z`) } });
    const shots = [at("2024-06-15T23:59:59"), at("2024-06-16T00:00:00"), at("2024-06-16T23:59:59.999"), at("2024-06-17T00:00:00")];
    const on = (op: "gte" | "lte", day: string) =>
      shots.filter((p) => matchesSmartCollection(p, [{ field: "captureDate", op, value: dateRuleValue(day, op)! }], "all")).map((p) => p.fileName);
    expect(on("gte", "2024-06-16")).toEqual(["2024-06-16T00:00:00", "2024-06-16T23:59:59.999", "2024-06-17T00:00:00"]);
    expect(on("lte", "2024-06-16")).toEqual(["2024-06-15T23:59:59", "2024-06-16T00:00:00", "2024-06-16T23:59:59.999"]);
    expect(dateRuleDay(dateRuleValue("2024-06-16", "lte")!)).toBe("2024-06-16");
    expect(dateRuleValue("2024-02-30", "gte")).toBeUndefined();
    expect(dateRuleValue("16-06-2024", "gte")).toBeUndefined();
  });

  it("matches shutter-speed rules: faster is a shorter time", () => {
    const shot = (shutter: number) => photo({ fileName: String(shutter), metadata: { shutter } });
    const shots = [shot(1 / 1000), shot(1 / 250), shot(1 / 60), shot(2)];
    const faster = shots.filter((p) => matchesSmartCollection(p, [{ field: "shutter", op: "lte", value: parseShutter("1/250")! }], "all"));
    expect(faster.map((p) => p.metadata.shutter)).toEqual([1 / 1000, 1 / 250]);
  });

  it("uses the import time, in the capture-date encoding, for photos without a capture date", () => {
    const imported = new Date(2024, 5, 16, 22, 30).getTime(); // 22:30 local time
    const p = photo({ fileName: "no-exif.png", importedAt: imported, metadata: {} });
    expect(matchesSmartCollection(p, [{ field: "captureDate", op: "gte", value: dateRuleValue("2024-06-16", "gte")! }], "all")).toBe(true);
    expect(matchesSmartCollection(p, [{ field: "captureDate", op: "lte", value: dateRuleValue("2024-06-16", "lte")! }], "all")).toBe(true);
  });
});

describe("edit history", () => {
  it("supports undo, redo, branching and snapshots", () => {
    let doc = createEditDocument("p1", false);
    const s1 = structuredClone(doc.settings);
    s1.light.exposure = 1;
    doc = commitEdit(doc, s1, "Exposure");
    const s2 = structuredClone(s1);
    s2.light.contrast = 20;
    doc = commitEdit(doc, s2, "Contrast");
    doc = addSnapshot(doc, "Before colour");
    doc = undo(doc);
    expect(doc.settings.light.contrast).toBe(0);
    expect(canRedo(doc)).toBe(true);
    doc = redo(doc);
    expect(doc.settings.light.contrast).toBe(20);
    doc = goToHistory(doc, 0);
    const s3 = structuredClone(doc.settings);
    s3.color.vibrance = 30;
    doc = commitEdit(doc, s3, "Vibrance");
    expect(doc.history.map((h) => h.label)).toEqual(["Import", "Vibrance"]);
    doc = restoreSnapshot(doc, doc.snapshots[0].id);
    expect(doc.settings.light.contrast).toBe(20);
    expect(doc.settings.color.vibrance).toBe(0);
  });

  it("caps history length", () => {
    let doc = createEditDocument("p1", false);
    for (let i = 0; i < MAX_HISTORY + 20; i++) {
      const s = structuredClone(doc.settings);
      s.light.exposure = i / 100;
      doc = commitEdit(doc, s, `Step ${i}`);
    }
    expect(doc.history).toHaveLength(MAX_HISTORY);
    expect(doc.historyIndex).toBe(MAX_HISTORY - 1);
  });
});

describe("keyword changes on a selection", () => {
  it("adds and removes without touching other keywords", async () => {
    const { applyKeywordChange, parseKeywords } = await import("./keywords");
    expect(parseKeywords(" beach, sun ,, beach ")).toEqual(["beach", "sun"]);
    expect(applyKeywordChange(["a", "b", "c"], ["d"], ["b"])).toEqual(["a", "c", "d"]);
    expect(applyKeywordChange(["x"], ["d"], ["b"])).toEqual(["x", "d"]);
    expect(applyKeywordChange(["d"], ["d"], [])).toEqual(["d"]);
  });
});

describe("batch rename", () => {
  it("names photos in order from a template, keeps extensions and avoids duplicates", async () => {
    const { planRename } = await import("./rename");
    const a = photo({ fileName: "IMG_0001.CR3", metadata: { ...photo().metadata, captureDate: Date.UTC(2024, 4, 3, 10) } });
    const b = photo({ fileName: "beach.jpg", folder: "2024/Beach", metadata: { ...photo().metadata, captureDate: Date.UTC(2024, 4, 4) } });
    const c = photo({ fileName: "noext" });
    expect(planRename([a, b, c], "{date:YYYY-MM-DD}-{seq:3}", 7).map((p) => p.to)).toEqual(["2024-05-03-007.cr3", "2024-05-04-008.jpg", "1970-01-01-009"]);
    // Same name twice: the second gets -2; unsafe characters are replaced.
    expect(planRename([a, photo({ fileName: "x.CR3" })], "trip").map((p) => p.to)).toEqual(["trip.cr3", "trip-2.cr3"]);
    expect(planRename([b], "a/b:c")[0]).toEqual({ id: b.id, from: "beach.jpg", to: "a_b_c.jpg" });
    expect(planRename([b], "{folder}-{name}")[0].to).toBe("Beach-beach.jpg");
    expect(planRename([a, b], "{name}.{ext}").map((p) => p.to)).toEqual(["IMG_0001.cr3", "beach.jpg"]);
  });

  it("limits sequence padding and name length, so a typo cannot freeze or crash the preview", async () => {
    const { planRename } = await import("./rename");
    const photos = Array.from({ length: 200 }, (_, i) => photo({ fileName: `p${i}.jpg` }));
    const plan = planRename(photos, "{seq:9999999999}", 1);
    expect(plan[0].to).toBe("0000000001.jpg");
    expect(planRename([photos[0]], "x".repeat(5000))[0].to).toBe(`${"x".repeat(200)}.jpg`);
    // The limit counts UTF-8 bytes, never splits a character and keeps the extension.
    const long = planRename([photos[0]], `${"日".repeat(150)}😀.{ext}`)[0].to;
    expect(long).toBe(`${"日".repeat(66)}.jpg`);
    expect(new TextEncoder().encode(long).length).toBeLessThanOrEqual(204);
    expect(planRename([photos[0]], `${"a".repeat(199)}😀`)[0].to).toBe(`${"a".repeat(199)}.jpg`);
  });
});
