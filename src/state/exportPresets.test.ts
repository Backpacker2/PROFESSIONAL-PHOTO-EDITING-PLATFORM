import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { getValue, setValue } from "@/modules/catalog";
import { DEFAULT_EXPORT_SETTINGS, type ExportPreset } from "@/modules/export";
import { getDb } from "./db";
import { useExport } from "./exportStore";

const PRESETS_KEY = "export.presets";

/**
 * Export presets sync between devices, so the stored list can grow after this tab loaded it
 * (a sync writes presets from other devices). Saving or deleting must build on what is stored:
 * writing the loaded list back would drop those presets, and the next sync would then delete
 * them on every device.
 */
describe("export presets", () => {
  it("keep presets a sync stored after they were loaded", async () => {
    const db = await getDb();
    await useExport.getState().load();
    const mine = await useExport.getState().savePreset("Mine", DEFAULT_EXPORT_SETTINGS);

    // A sync stores a preset made on another device; this tab's list is now out of date.
    const stored = (await getValue<ExportPreset[]>(db, PRESETS_KEY)) ?? [];
    await setValue(db, PRESETS_KEY, [...stored, { id: "from-b", name: "From B", settings: DEFAULT_EXPORT_SETTINGS }]);

    const added = await useExport.getState().savePreset("Also mine", DEFAULT_EXPORT_SETTINGS);
    expect(((await getValue<ExportPreset[]>(db, PRESETS_KEY)) ?? []).map((p) => p.name)).toEqual(["Mine", "From B", "Also mine"]);
    expect(useExport.getState().userPresets.map((p) => p.name)).toEqual(["Mine", "From B", "Also mine"]);

    // Another sync before a delete: the delete keeps that preset too.
    const before = (await getValue<ExportPreset[]>(db, PRESETS_KEY)) ?? [];
    await setValue(db, PRESETS_KEY, [...before, { id: "from-c", name: "From C", settings: DEFAULT_EXPORT_SETTINGS }]);
    await useExport.getState().deletePreset(mine.id);
    await useExport.getState().deletePreset(added.id);
    expect(((await getValue<ExportPreset[]>(db, PRESETS_KEY)) ?? []).map((p) => p.name)).toEqual(["From B", "From C"]);
    expect(useExport.getState().userPresets.map((p) => ({ name: p.name, builtIn: p.builtIn }))).toEqual([
      { name: "From B", builtIn: false },
      { name: "From C", builtIn: false },
    ]);
  });

  it("are not lost when two saves overlap", async () => {
    const db = await getDb();
    await setValue(db, PRESETS_KEY, []);
    await Promise.all([useExport.getState().savePreset("One", DEFAULT_EXPORT_SETTINGS), useExport.getState().savePreset("Two", DEFAULT_EXPORT_SETTINGS)]);
    expect(((await getValue<ExportPreset[]>(db, PRESETS_KEY)) ?? []).map((p) => p.name).sort()).toEqual(["One", "Two"]);
  });
});
