import "fake-indexeddb/auto";
// The stores persist to localStorage; give them an in-memory one (the test runs in Node).
const memory = new Map<string, string>();
globalThis.localStorage ??= {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, v),
  removeItem: (k: string) => void memory.delete(k),
  clear: () => memory.clear(),
  key: (i: number) => [...memory.keys()][i] ?? null,
  get length() {
    return memory.size;
  },
} as Storage;
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createId } from "@/lib/id";
import { addPhoto, getEdit, savePreset } from "@/modules/catalog/repository";
import type { Photo } from "@/modules/catalog/types";
import type { Preset } from "@/modules/presets/types";
import type { Workflow } from "@/modules/workflow/workflows";
import { useCatalog } from "./catalogStore";
import { getDb } from "./db";
import { useView } from "./viewStore";
import { useWorkflows } from "./workflowStore";

/** Runner tests against a real (in-memory) catalog: every automatic step changes stored data. */

function photo(fileName: string): Photo {
  return {
    id: createId(),
    fileName,
    kind: "jpeg",
    mimeType: "image/jpeg",
    fileSize: 3,
    hash: createId(),
    importedAt: 1000,
    folder: "2024",
    metadata: {},
    width: 100,
    height: 80,
    rating: 0,
    flag: null,
    colorLabel: null,
    favorite: false,
    albumIds: [],
  };
}

function preset(partial: Partial<Preset> = {}): Preset {
  return {
    id: createId(),
    name: "Warm",
    group: "Test",
    category: "User",
    favorite: false,
    createdAt: 0,
    updatedAt: 0,
    supportsAmount: true,
    settings: { light: { exposure: 1 } },
    adaptive: {},
    ...partial,
  };
}

const blob = () => new Blob([new Uint8Array([1, 2, 3])]);
let ids: string[] = [];

/** Resolves once the run is no longer running (it waits, finishes, fails or is cancelled). */
async function settle(): Promise<void> {
  for (let i = 0; i < 200 && useWorkflows.getState().run?.status === "running"; i++) await new Promise((r) => setTimeout(r, 5));
}

function workflow(steps: Workflow["steps"]): string {
  return useWorkflows.getState().save({ id: createId(), name: "Test", description: "", steps }).id;
}

beforeAll(async () => {
  const db = await getDb();
  const photos = [photo("a.jpg"), photo("b.jpg"), photo("c.jpg")];
  for (const p of photos) await addPhoto(db, p, blob(), { thumbnail: blob(), preview: blob() });
  ids = photos.map((p) => p.id);
});

beforeEach(async () => {
  useWorkflows.setState({ run: null, custom: [] });
  useView.setState({ source: { kind: "all" }, selection: [], activeId: null });
  await useCatalog.getState().load();
  await useCatalog.getState().update(ids, () => ({ rating: 0, flag: null, colorLabel: null, deletedAt: undefined }));
});

describe("workflow runner", () => {
  it("runs automatic steps on the photo set and skips trashed photos", async () => {
    await useCatalog.getState().trash([ids[2]]);
    const p = preset();
    await savePreset(await getDb(), p);
    await useCatalog.getState().load();
    useWorkflows.getState().start(
      workflow([
        { id: "1", type: "setFlag", flag: "pick" },
        { id: "2", type: "setRating", rating: 4 },
        { id: "3", type: "applyPreset", presetId: p.id, amount: 0.5 },
      ]),
      ids,
    );
    await settle();
    const run = useWorkflows.getState().run!;
    expect(run.status).toBe("done");
    expect(run.log).toEqual([
      "Flag as picked: 2 photos flagged",
      "Rate 4★: 2 photos rated",
      "Apply preset “Warm” at 50 %: applied to 2 photos",
      "Finished with 2 photos.",
    ]);
    const byId = new Map(useCatalog.getState().photos.map((x) => [x.id, x]));
    expect([ids[0], ids[1]].map((id) => [byId.get(id)!.flag, byId.get(id)!.rating])).toEqual([
      ["pick", 4],
      ["pick", 4],
    ]);
    expect(byId.get(ids[2])!.flag).toBeNull(); // in the trash: untouched
    const doc = await getEdit(await getDb(), ids[0]);
    expect(doc?.settings.light.exposure).toBeCloseTo(0.5);
    expect(doc?.history.at(-1)?.label).toBe("Preset: Warm (50 %)");
  });

  it("a manual cull step shows only the run's photos and restores the view afterwards", async () => {
    useView.setState({ source: { kind: "folder", folder: "2024" } });
    useWorkflows.getState().start(workflow([{ id: "1", type: "cull", instruction: "Cull" }, { id: "2", type: "filter", by: "picked", rating: 3, label: "green" }]), [ids[0], ids[1]]);
    await settle();
    expect(useWorkflows.getState().run).toMatchObject({ status: "waiting", waitingFor: "manual" });
    expect(useView.getState().source).toEqual({ kind: "workflow", name: "Test", photoIds: [ids[0], ids[1]] });
    expect(useView.getState().selection).toEqual([ids[0]]);
    expect(useView.getState().libraryView).toBe("loupe");

    await useCatalog.getState().update([ids[1]], () => ({ flag: "pick" }));
    useWorkflows.getState().continueRun();
    await settle();
    expect(useView.getState().source).toEqual({ kind: "folder", folder: "2024" });
    expect(useWorkflows.getState().run).toMatchObject({ status: "done", photoIds: [ids[1]] });
  });

  it("asks before a confirm step, can skip it, and can be cancelled", async () => {
    useWorkflows.getState().start(
      workflow([
        { id: "1", type: "setRating", rating: 5, confirm: true },
        { id: "2", type: "cull", instruction: "Cull" },
        { id: "3", type: "setRating", rating: 2 },
      ]),
      ids.slice(0, 2),
    );
    await settle();
    expect(useWorkflows.getState().run).toMatchObject({ status: "waiting", waitingFor: "confirm" });
    useWorkflows.getState().skipStep();
    await settle();
    expect(useWorkflows.getState().run?.log).toEqual(["Set rating: skipped"]);
    expect(useView.getState().source.kind).toBe("workflow");

    useWorkflows.getState().cancelRun();
    expect(useWorkflows.getState().run?.status).toBe("cancelled");
    expect(useView.getState().source).toEqual({ kind: "all" });
    expect(useCatalog.getState().photos.filter((x) => ids.includes(x.id)).map((x) => x.rating)).toEqual([0, 0, 0]);
  });

  it("a step of a cancelled run that fails later does not affect the next run", async () => {
    const p = preset({ adaptive: { autoTone: true } }); // decodes the original: fails on the fake 3-byte file
    await savePreset(await getDb(), p);
    await useCatalog.getState().load();
    useWorkflows.getState().start(workflow([{ id: "1", type: "applyPreset", presetId: p.id, amount: 1 }]), [ids[0]]);
    const failing = useWorkflows.getState().run!.workflow;
    useWorkflows.getState().cancelRun();
    useWorkflows.getState().dismissRun();
    useWorkflows.getState().start(workflow([{ id: "1", type: "cull", instruction: "Cull" }]), [ids[1]]);
    await settle();
    await new Promise((r) => setTimeout(r, 200)); // let the old step reject
    const run = useWorkflows.getState().run!;
    expect(run.workflow).not.toBe(failing);
    expect(run.status).toBe("waiting");
    expect(run.error).toBeUndefined();
  });

  it("reports a failing step with the step and the reason", async () => {
    useWorkflows.getState().start(workflow([{ id: "1", type: "applyPreset", presetId: "missing", amount: 1 }]), [ids[0]]);
    await settle();
    expect(useWorkflows.getState().run).toMatchObject({ status: "failed" });
    expect(useWorkflows.getState().run?.error).toMatch(/no longer exists/);
  });
});
