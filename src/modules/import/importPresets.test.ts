import { describe, expect, it } from "vitest";
import { DEFAULT_IMPORT_SETTINGS, keywordList, normalizeImportPresets, normalizeImportSettings } from "./importPresets";

describe("import presets", () => {
  it("normalises stored settings: wrong types and missing fields take the defaults", () => {
    expect(normalizeImportSettings(undefined)).toEqual(DEFAULT_IMPORT_SETTINGS);
    expect(normalizeImportSettings({ folder: "Trips/{camera}", rename: 5, skipDuplicates: false, keywords: ["x"], extra: 1 })).toEqual({
      ...DEFAULT_IMPORT_SETTINGS,
      folder: "Trips/{camera}",
      skipDuplicates: false,
    });
  });

  it("keeps well-formed presets only, once per id, with trimmed names", () => {
    const presets = normalizeImportPresets([
      { id: "a", name: " Beach ", settings: { artist: "Sam" } },
      { id: "a", name: "Duplicate id", settings: {} },
      { id: "", name: "No id" },
      { id: "b", name: "   " },
      null,
      "text",
      { id: "c", name: "No settings" },
    ]);
    expect(presets.map((p) => [p.id, p.name])).toEqual([
      ["a", "Beach"],
      ["c", "No settings"],
    ]);
    expect(presets[0].settings).toEqual({ ...DEFAULT_IMPORT_SETTINGS, artist: "Sam" });
    expect(presets[1].settings).toEqual(DEFAULT_IMPORT_SETTINGS);
    expect(normalizeImportPresets({ id: "a" })).toEqual([]);
  });

  it("splits typed keywords", () => {
    expect(keywordList(" beach, summer ,, ")).toEqual(["beach", "summer"]);
    expect(keywordList("")).toEqual([]);
  });
});
