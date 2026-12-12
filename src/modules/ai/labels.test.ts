import { describe, expect, it } from "vitest";
import { matchesFilter } from "@/modules/catalog/query";
import type { Photo } from "@/modules/catalog/types";
import { Labeler, MAX_FAILURES_IN_A_ROW, needsLabels, type LabelerDeps } from "./labeler";
import { labelsFrom, LABELS_VERSION } from "./labels";
import type { LabelResponse } from "./labelTypes";

describe("search labels", () => {
  it("keep confident detections first, add broader words and a few confident classes", () => {
    const labels = labelsFrom(
      [
        { name: "tie", score: 0.72 },
        { name: "person", score: 0.98 },
        { name: "person", score: 0.9 },
        { name: "dog", score: 0.4 }, // not confident enough
      ],
      [
        { name: "suit", score: 0.5 },
        { name: "groom", score: 0.22 }, // below the class threshold
        { name: "Windsor tie", score: 0.3 },
      ],
    );
    expect(labels).toEqual(["person", "tie", "people", "suit", "windsor tie"]);
    expect(labelsFrom([{ name: "cat", score: 0.8 }, { name: "sandwich", score: 0.6 }], [])).toEqual(["cat", "sandwich", "animal", "food"]);
    expect(labelsFrom([], [{ name: "a", score: 0.9 }, { name: "b", score: 0.8 }, { name: "c", score: 0.7 }, { name: "d", score: 0.6 }])).toEqual(["a", "b", "c"]);
    expect(labelsFrom([], [])).toEqual([]);
  });

  it("are found by the library search", () => {
    const photo = { id: "p", fileName: "IMG_1.jpg", folder: "", metadata: {}, albumIds: [], aiLabels: ["dog", "animal", "seashore"] } as unknown as Photo;
    expect(matchesFilter(photo, { text: "dog" })).toBe(true);
    expect(matchesFilter(photo, { text: "animal seashore" })).toBe(true);
    expect(matchesFilter(photo, { text: "cat" })).toBe(false);
  });
});

/** A small catalog in memory with a fake label worker. */
function setup(options: { thumbnails?: Set<string>; reply?: (n: number, photoId: string) => LabelResponse } = {}) {
  let photos: Photo[] = ["a", "b", "c"].map((id) => ({ id, deletedAt: undefined }) as unknown as Photo);
  const statuses: [number, string | null][] = [];
  let calls = 0;
  const deps: LabelerDeps = {
    photos: () => photos,
    image: async (p) => (!options.thumbnails || options.thumbnails.has(p.id) ? ({ id: p.id } as unknown as ImageBitmap) : null),
    // The fake image carries the photo id, so a reply can depend on the photo.
    label: async (image) => {
      const id = (image as unknown as { id: string }).id;
      return options.reply?.(calls++, id) ?? (calls++, { ok: true, detections: [{ name: "dog", score: 0.9 }], classes: [] });
    },
    save: async (id, labels) => {
      photos = photos.map((p) => (p.id === id ? { ...p, aiLabels: labels, aiLabelsVersion: LABELS_VERSION } : p));
    },
    status: (remaining, error) => {
      // A labeler that loops fails the test instead of hanging it.
      if (statuses.push([remaining, error]) > 100) throw new Error("the labeler keeps looping");
    },
  };
  return {
    labeler: new Labeler(deps),
    photos: () => photos,
    add: (p: Partial<Photo>) => (photos = [...photos, p as Photo]),
    statuses,
    calls: () => calls,
  };
}

describe("background labelling", () => {
  it("labels each photo once and reports progress", async () => {
    const t = setup();
    await t.labeler.run();
    expect(t.photos().map((p) => p.aiLabels)).toEqual([["dog", "animal"], ["dog", "animal"], ["dog", "animal"]]);
    expect(t.statuses.map((s) => s[0])).toEqual([3, 2, 1, 0]);
    await t.labeler.run();
    expect(t.calls()).toBe(3);
    // Trashed photos are not labelled; older label versions are labelled again.
    t.add({ id: "d", deletedAt: 1 });
    t.add({ id: "e", aiLabelsVersion: LABELS_VERSION - 1 });
    expect(t.photos().filter(needsLabels).map((p) => p.id)).toEqual(["e"]);
    await t.labeler.run();
    expect(t.calls()).toBe(4);
  });

  it("extends a running run with photos added meanwhile", async () => {
    const t = setup();
    const first = t.labeler.run();
    t.add({ id: "late" });
    void t.labeler.run(); // while running: picked up by the same run
    await first;
    expect(t.photos().find((p) => p.id === "late")?.aiLabels).toEqual(["dog", "animal"]);
    expect(t.calls()).toBe(4);
  });

  it("skips photos without a thumbnail and stops with the reason when the models fail", async () => {
    const skipping = setup({ thumbnails: new Set(["a", "c"]) });
    await skipping.labeler.run();
    expect(skipping.photos().map((p) => p.aiLabelsVersion)).toEqual([LABELS_VERSION, undefined, LABELS_VERSION]);

    const failing = setup({ reply: () => ({ ok: false, error: "model missing", fatal: true }) });
    await failing.labeler.run();
    expect(failing.calls()).toBe(1);
    expect(failing.statuses.at(-1)).toEqual([3, "model missing"]);
    await failing.labeler.run(); // not tried again until the page is loaded again
    expect(failing.calls()).toBe(1);
  });

  it("goes on after one photo fails and leaves it out; stops after several failures in a row", async () => {
    const dog: LabelResponse = { ok: true, detections: [{ name: "dog", score: 0.9 }], classes: [] };
    // Photo "b" always fails. Later runs (every catalog change starts one) neither send it again
    // nor stop labelling because of it, so a later import is still labelled.
    const once = setup({ reply: (_, id) => (id === "b" ? { ok: false, error: "bad image" } : dog) });
    for (let run = 0; run < 5; run++) await once.labeler.run();
    once.add({ id: "imported" });
    await once.labeler.run();
    expect(once.calls()).toBe(4); // a, b (once), c, imported
    expect(once.statuses.at(-1)).toEqual([0, null]);
    expect(once.photos().map((p) => p.aiLabelsVersion)).toEqual([LABELS_VERSION, undefined, LABELS_VERSION, LABELS_VERSION]);

    // Failures at the end of one run do not count towards the limit in the next run.
    const ends = setup({ reply: (_, id) => (["b", "c", "d"].includes(id) ? { ok: false, error: "bad image" } : dog) });
    await ends.labeler.run(); // a ok, b and c fail
    ends.add({ id: "d" }); // fails: one failure in this run
    ends.add({ id: "e" });
    await ends.labeler.run();
    expect(ends.statuses.at(-1)).toEqual([0, null]);
    expect(ends.photos().find((p) => p.id === "e")?.aiLabelsVersion).toBe(LABELS_VERSION);

    // Failures that are not in a row never stop labelling.
    const scattered = setup({ reply: (n) => (n % 2 === 0 ? { ok: false, error: "bad image" } : dog) });
    for (const id of ["d", "e", "f"]) scattered.add({ id });
    await scattered.labeler.run();
    expect(scattered.calls()).toBe(6);
    expect(scattered.statuses.at(-1)).toEqual([0, null]);

    const always = setup({ reply: () => ({ ok: false, error: "stalled" }) });
    always.add({ id: "d" });
    await always.labeler.run();
    expect(always.calls()).toBe(MAX_FAILURES_IN_A_ROW);
    expect(always.statuses.at(-1)?.[1]).toBe("stalled");
  });

  it("never loops when a save does not show up in the catalog", async () => {
    const t = setup();
    let saves = 0;
    const labeler = new Labeler({
      photos: t.photos,
      image: async () => ({}) as ImageBitmap,
      label: async () => ({ ok: true, detections: [], classes: [] }),
      save: async () => {
        if (++saves > 10) throw new Error("saved over and over"); // ends a loop instead of hanging
      },
      status: () => {},
    });
    await labeler.run();
    expect(saves).toBe(3); // each photo tried once
  });
});
