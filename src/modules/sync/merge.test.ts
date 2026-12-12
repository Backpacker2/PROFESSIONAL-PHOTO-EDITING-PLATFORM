import { describe, expect, it } from "vitest";
import { addSnapshot, commitEdit, createEditDocument } from "@/modules/develop/editDocument";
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

  it("takes the changed side when only one side changed", () => {
    const local = withExposure(doc, 1);
    expect(mergeEditDocuments(doc, local, doc, 0, () => "x")).toEqual({ value: local, conflicted: false });
    expect(mergeEditDocuments(doc, doc, local, 0, () => "x")).toEqual({ value: local, conflicted: false });
  });
});
