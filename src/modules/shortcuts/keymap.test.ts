import { describe, expect, it } from "vitest";
import { assignCombo, comboFromEvent, commandFor, formatCombo, removeCombo, resetCommandCombos, resolveKeymap, sanitizeOverrides, SHORTCUT_IDS } from "./keymap";

const key = (k: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }> = {}) => ({
  key: k,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  ...mods,
});

describe("comboFromEvent", () => {
  it("normalises letters, modifiers and special keys", () => {
    expect(comboFromEvent(key("e", { ctrlKey: true, shiftKey: true }))).toBe("Mod+Shift+E");
    expect(comboFromEvent(key("E", { metaKey: true, shiftKey: true }))).toBe("Mod+Shift+E");
    expect(comboFromEvent(key("ArrowLeft"))).toBe("ArrowLeft");
    expect(comboFromEvent(key("ArrowLeft", { shiftKey: true }))).toBe("Shift+ArrowLeft");
    expect(comboFromEvent(key(" "))).toBe("Space");
  });

  it("leaves Shift out for symbols and digits, which Shift already changes", () => {
    expect(comboFromEvent(key("?", { shiftKey: true }))).toBe("?");
    expect(comboFromEvent(key("!", { shiftKey: true }))).toBe("!");
    expect(comboFromEvent(key("'", { ctrlKey: true }))).toBe("Mod+'");
  });

  it("ignores lone modifier keys", () => {
    expect(comboFromEvent(key("Shift", { shiftKey: true }))).toBeNull();
    expect(comboFromEvent(key("Control", { ctrlKey: true }))).toBeNull();
  });
});

describe("keymap", () => {
  it("has defaults for every command without duplicates", () => {
    const keymap = resolveKeymap();
    const all = SHORTCUT_IDS.flatMap((id) => keymap[id]);
    expect(new Set(all).size).toBe(all.length);
    expect(commandFor(keymap, "Mod+Shift+E")).toBe("photo.export");
    expect(commandFor(keymap, "Mod+Y")).toBe("edit.redo");
  });

  it("moves a combination to its new command and reports where it came from", () => {
    const { overrides, taken } = assignCombo({}, "photo.export", "P");
    expect(taken).toBe("flag.pick");
    const keymap = resolveKeymap(overrides);
    expect(keymap["photo.export"]).toEqual(["Mod+Shift+E", "P"]);
    expect(keymap["flag.pick"]).toEqual([]);
    expect(commandFor(keymap, "P")).toBe("photo.export");
  });

  it("resetting a command takes its defaults back from the command that got them", () => {
    const { overrides } = assignCombo({}, "develop.open", "G");
    const reset = resolveKeymap(resetCommandCombos(overrides, "library.grid"));
    expect(reset["library.grid"]).toEqual(["G"]);
    expect(reset["develop.open"]).toEqual(["D"]);
    const all = SHORTCUT_IDS.flatMap((id) => reset[id]);
    expect(new Set(all).size).toBe(all.length);
  });

  it("removes combinations and keeps the other defaults", () => {
    const overrides = removeCombo({}, "photo.trash", "Backspace");
    expect(resolveKeymap(overrides)["photo.trash"]).toEqual(["Delete"]);
    expect(resolveKeymap(overrides)["flag.pick"]).toEqual(["P"]);
  });

  it("a user's own assignment wins over a default added later", () => {
    // Before the split view shortcut existed, the user gave Y to "rename".
    const keymap = resolveKeymap({ "photo.rename": ["F2", "Y"] });
    expect(commandFor(keymap, "Y")).toBe("photo.rename");
    expect(keymap["develop.splitView"]).toEqual([]);
    expect(commandFor(resolveKeymap(), "Y")).toBe("develop.splitView");
  });

  it("drops unknown commands and bad values from stored data", () => {
    expect(sanitizeOverrides({ "flag.pick": ["K", "K", 3], nope: ["X"], toString: ["Y"] })).toEqual({ "flag.pick": ["K"] });
    expect(sanitizeOverrides("junk")).toEqual({});
  });

  it("formats combinations for display", () => {
    expect(formatCombo("Mod+Shift+E")).toBe("Ctrl+Shift+E");
    expect(formatCombo("Mod+Shift+E", true)).toBe("⌘⇧E");
    expect(formatCombo("ArrowLeft")).toBe("←");
  });
});
