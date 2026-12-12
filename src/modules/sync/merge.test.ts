import { describe, expect, it } from "vitest";
import { addSnapshot, commitEdit, createEditDocument, deleteSnapshot } from "@/modules/develop/editDocument";
import { cloneSettings } from "@/modules/develop/settings";
import { CONFLICT_SNAPSHOT_NAME, mergeEditDocuments, mergeJson } from "./merge";

describe("mergeJson", () => {
  const base = { rating: 0, flag: null, title: "a", albumIds: ["x"], metadata: { iso: 100, keywords: ["k1"] } };

  it("takes each side's own changes", () => {
    const local = { ...base, rating: 4, metadata: { ...base.metadata, iso: 200 } };
    const remote = { ...base, flag: "pick", title: "b" };
    expect(mergeJson(base, local, remote)).toEqual({
      value: { rating: 4, flag: "pick", title: "b", albumIds: ["x"], metadata: { iso: 200, keywords: ["k1"] } },
      conflicted: false,
    });
  });

  it("merges lists of names as sets", () => {
    const local = { ...base, albumIds: ["x", "y"], metadata: { ...base.metadata, keywords: [] } };
    const remote = { ...base, albumIds: ["z"], metadata: { ...base.metadata, keywords: ["k1", "k2"] } };
    expect(mergeJson(base, local, remote).value).toMatchObject({ albumIds: ["z", "y"], metadata: { keywords: ["k2"] } });
  });

  it("keeps the cloud's value when both changed the same field, and says so", () => {
    expect(mergeJson(base, { ...base, rating: 2 }, { ...base, rating: 5 })).toEqual({ value: { ...base, rating: 5 }, conflicted: true });
  });

  it("treats lists of numbers as one value (colours, curves): a change on both sides is a conflict", () => {
    const b = { sample: [0.5, 0.5, 0.5], curve: [0, 0, 255, 255] };
    const local = { sample: [0.9, 0.5, 0.5], curve: [0, 0, 128, 140, 255, 255] };
    const remote = { sample: [0.5, 0.5, 0.1], curve: [0, 10, 255, 255] };
    expect(mergeJson(b, local, remote)).toEqual({ value: remote, conflicted: true });
    expect(mergeJson(b, local, b).value).toEqual(local);
  });

  it("merges lists of records with ids record by record", () => {
    const web = { id: "w", name: "Web" };
    const print = { id: "p", name: "Print" };
    // Two devices that each had a list before their first sync keep both.
    expect(mergeJson(undefined, [print], [web])).toEqual({ value: [web, print], conflicted: false });
    // Additions on both sides, a rename here and a delete there.
    const b = [web, print, { id: "x", name: "Old" }];
    const local = [{ ...web, name: "Web 2" }, print, { id: "x", name: "Old" }, { id: "a", name: "A new" }];
    const remote = [web, { id: "b", name: "B new" }, { id: "x", name: "Old" }];
    expect(mergeJson(b, local, remote).value).toEqual([{ ...web, name: "Web 2" }, { id: "b", name: "B new" }, { id: "x", name: "Old" }, { id: "a", name: "A new" }]);
    // A record deleted here and unchanged in the cloud goes; one added there stays.
    expect(mergeJson([web, print], [web], [web, print, { id: "n", name: "New" }]).value).toEqual([web, { id: "n", name: "New" }]);
    // A record deleted on one side but changed on the other is kept.
    expect(mergeJson([web], [], [{ ...web, name: "Web 3" }]).value).toEqual([{ ...web, name: "Web 3" }]);
  });

  it("merges fields marked atomic as one value", () => {
    const b = { name: "P", settings: { light: { exposure: 0, contrast: 0 } } };
    const local = { name: "P2", settings: { light: { exposure: 1, contrast: 0 } } };
    const remote = { name: "P", settings: { light: { exposure: 0, contrast: 20 } } };
    const atomic = (path: readonly string[]) => path.length === 1 && path[0] === "settings";
    expect(mergeJson(b, local, remote, atomic)).toEqual({ value: { name: "P2", settings: remote.settings }, conflicted: true });
  });

  it("handles fields added or removed on one side", () => {
    const { title: _removed, ...local } = base;
    void _removed;
    const remote = { ...base, deletedAt: 5 };
    expect(mergeJson(base, local, remote).value).toEqual({ rating: 0, flag: null, albumIds: ["x"], metadata: base.metadata, deletedAt: 5 });
  });
});

describe("mergeEditDocuments", () => {
  const doc = createEditDocument("p1", false);
  const withExposure = (d: typeof doc, ev: number) => {
    const s = cloneSettings(d.settings);
    s.light.exposure = ev;
    return commitEdit(d, s, "Exposure");
  };

  it("keeps the cloud's edit and this device's settings as a snapshot", () => {
    const local = addSnapshot(withExposure(doc, 1), "Mine");
    const remote = withExposure(doc, -1);
    const { value, conflicted } = mergeEditDocuments(doc, local, remote, 1000, () => "snap-1");
    expect(conflicted).toBe(true);
    expect(value.settings.light.exposure).toBe(-1);
    expect(value.history).toEqual(remote.history);
    expect(value.snapshots.map((s) => s.name)).toEqual(["Mine", CONFLICT_SNAPSHOT_NAME]);
    expect(value.snapshots[1]).toMatchObject({ id: "snap-1", createdAt: 1000, settings: local.settings });
  });

  it("does not add the conflict snapshot twice when a merge is repeated", () => {
    const local = withExposure(doc, 1);
    const remote = withExposure(doc, -1);
    const once = mergeEditDocuments(doc, local, remote, 1000, () => "snap-1").value;
    // The cloud got the merge, this device did not (interrupted): the next merge.
    const again = mergeEditDocuments(doc, local, once, 2000, () => "snap-2").value;
    expect(again.snapshots.filter((s) => s.name === CONFLICT_SNAPSHOT_NAME)).toHaveLength(1);
  });

  it("takes the changed side when only one side changed", () => {
    const local = withExposure(doc, 1);
    expect(mergeEditDocuments(doc, local, doc, 0, () => "x")).toEqual({ value: local, conflicted: false });
    expect(mergeEditDocuments(doc, doc, local, 0, () => "x")).toEqual({ value: local, conflicted: false });
  });

  it("keeps a snapshot deleted on the other side deleted, and adds only snapshots added here", () => {
    const base = addSnapshot(doc, "Old");
    const old = base.snapshots[0].id;
    const local = addSnapshot(withExposure(base, 1), "New here");
    const remote = deleteSnapshot(withExposure(base, -1), old);
    const { value } = mergeEditDocuments(base, local, remote, 1000, () => "snap-1");
    expect(value.snapshots.map((x) => x.name)).toEqual(["New here", CONFLICT_SNAPSHOT_NAME]);
  });

  it("keeps no settings snapshot when this side did not change the settings", () => {
    const base = withExposure(doc, 0.5);
    const local = addSnapshot(base, "Only a snapshot here");
    const remote = withExposure(base, -1);
    const { value, conflicted } = mergeEditDocuments(base, local, remote, 1000, () => "snap-1");
    expect(conflicted).toBe(false);
    expect(value.settings.light.exposure).toBe(-1);
    expect(value.snapshots.map((x) => x.name)).toEqual(["Only a snapshot here"]);
  });
});
