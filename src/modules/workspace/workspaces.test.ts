import { describe, expect, it } from "vitest";
import {
  BUILT_IN_WORKSPACES,
  sectionsOf,
  hiddenPanels,
  normalizeWorkspace,
  PANEL_IDS,
  placePanel,
  removePanel,
  shiftPanel,
  togglePin,
  visiblePanels,
  type Workspace,
} from "./workspaces";

const essentials = BUILT_IN_WORKSPACES[0];

describe("built-in workspaces", () => {
  it("are ten valid workspaces with unique ids", () => {
    expect(BUILT_IN_WORKSPACES).toHaveLength(10);
    expect(new Set(BUILT_IN_WORKSPACES.map((w) => w.id)).size).toBe(10);
    for (const w of BUILT_IN_WORKSPACES) expect(normalizeWorkspace(w)).toEqual(w);
  });

  it("each give both modules something to show", () => {
    for (const w of BUILT_IN_WORKSPACES) {
      expect([...visiblePanels(w, "left", "library"), ...visiblePanels(w, "right", "library")].length).toBeGreaterThan(0);
      expect([...visiblePanels(w, "left", "develop"), ...visiblePanels(w, "right", "develop")].length).toBeGreaterThan(0);
    }
  });

  it("the default shows every panel", () => {
    expect(hiddenPanels(essentials)).toEqual([]);
  });
});

describe("normalizeWorkspace", () => {
  it("drops unknown and duplicate panels and clamps widths", () => {
    const w = normalizeWorkspace({
      id: "x",
      name: " ",
      left: ["basic", "nope", "basic"] as never,
      right: ["basic", "info"],
      pinned: ["info", "crop"],
      expanded: ["basic", "basic"],
      leftWidth: 5000,
      rightWidth: Number.NaN,
    });
    expect(w).toMatchObject({ name: "Workspace", left: ["basic"], right: ["info"], pinned: ["info"], expanded: ["basic"], leftWidth: 480, rightWidth: 320 });
  });
});

describe("editing", () => {
  const w: Workspace = normalizeWorkspace({ id: "w", left: ["sources", "presets"], right: ["info", "histogram", "basic"] });

  it("moves panels within and between columns", () => {
    expect(shiftPanel(w, "basic", -1).right).toEqual(["info", "basic", "histogram"]);
    expect(shiftPanel(w, "info", -1).right).toEqual(["info", "histogram", "basic"]);
    const moved = placePanel(w, "histogram", "left", 1);
    expect(moved.left).toEqual(["sources", "histogram", "presets"]);
    expect(moved.right).toEqual(["info", "basic"]);
  });

  it("adds hidden panels and removes them again with their pin", () => {
    const added = togglePin(placePanel(w, "crop", "right", 99), "crop");
    expect(added.right.at(-1)).toBe("crop");
    expect(added.pinned).toEqual(["crop"]);
    const removed = removePanel(added, "crop");
    expect(removed.pinned).toEqual([]);
    expect(hiddenPanels(removed)).toContain("crop");
  });

  it("shows only the module's panels, pinned ones first", () => {
    const pinned = togglePin(w, "basic");
    expect(visiblePanels(pinned, "right", "develop")).toEqual(["basic", "histogram"]);
    expect(visiblePanels(pinned, "right", "library")).toEqual(["info"]);
  });

  it("covers every panel id", () => {
    expect(PANEL_IDS).toContain("calibration");
    expect(togglePin(w, "calibration")).toBe(w); // hidden panels cannot be pinned
  });
});

describe("sectionsOf", () => {
  it("covers every section inside a panel", () => {
    expect(sectionsOf(["sources", "basic", "copyPaste", "history"])).toEqual(["sources", "folders", "albums", "basic", "snapshots", "history"]);
  });
});
