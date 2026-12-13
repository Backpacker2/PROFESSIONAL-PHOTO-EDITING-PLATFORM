/**
 * Keyboard shortcuts as data: every app command has an id, a label and default key
 * combinations; users can replace the combinations of any command.
 *
 * Combination format: modifiers then key, joined by "+", e.g. "Mod+Shift+E", "Alt+1", "?".
 * "Mod" is Ctrl on Windows/Linux and Cmd on macOS. Letter keys are upper case. For symbol and
 * digit keys Shift is not part of the combination, because it already changes the key
 * ("?" is Shift+/ on a US layout, but other layouts differ).
 */

export const SHORTCUT_ACTIONS = {
  "library.grid": { label: "Library grid", defaults: ["G"] },
  "library.loupe": { label: "Library loupe", defaults: ["E"] },
  "develop.open": { label: "Develop the active photo", defaults: ["D"] },
  "library.compare": { label: "Compare the two selected photos", defaults: ["C"] },
  "view.fullscreen": { label: "Toggle fullscreen", defaults: ["F"] },
  "rating.0": { label: "Clear rating", defaults: ["0"] },
  "rating.1": { label: "Rate 1 star", defaults: ["1"] },
  "rating.2": { label: "Rate 2 stars", defaults: ["2"] },
  "rating.3": { label: "Rate 3 stars", defaults: ["3"] },
  "rating.4": { label: "Rate 4 stars", defaults: ["4"] },
  "rating.5": { label: "Rate 5 stars", defaults: ["5"] },
  "label.red": { label: "Toggle red label", defaults: ["6"] },
  "label.yellow": { label: "Toggle yellow label", defaults: ["7"] },
  "label.green": { label: "Toggle green label", defaults: ["8"] },
  "label.blue": { label: "Toggle blue label", defaults: ["9"] },
  "flag.pick": { label: "Pick", defaults: ["P"] },
  "flag.reject": { label: "Reject", defaults: ["X"] },
  "flag.none": { label: "Unflag", defaults: ["U"] },
  "photo.previous": { label: "Previous photo", defaults: ["ArrowLeft"] },
  "photo.next": { label: "Next photo", defaults: ["ArrowRight"] },
  "select.all": { label: "Select all", defaults: ["Mod+A"] },
  "photo.trash": { label: "Move to trash (restore inside the trash)", defaults: ["Delete", "Backspace"] },
  "photo.virtualCopy": { label: "Create virtual copy", defaults: ["Mod+'"] },
  "edit.undo": { label: "Undo (Develop)", defaults: ["Mod+Z"] },
  "edit.redo": { label: "Redo (Develop)", defaults: ["Mod+Shift+Z", "Mod+Y"] },
  "develop.beforeAfter": { label: "Before / after (Develop)", defaults: ["\\"] },
  "develop.splitView": { label: "Before / after split view (Develop)", defaults: ["Y"] },
  "develop.crop": { label: "Crop on the photo (Develop)", defaults: ["R"] },
  "settings.copy": { label: "Copy settings (Develop)", defaults: ["Mod+Shift+C"] },
  "settings.paste": { label: "Paste settings onto the selection", defaults: ["Mod+Shift+V"] },
  "photo.export": { label: "Export the selection", defaults: ["Mod+Shift+E"] },
  "photo.rename": { label: "Rename the selection", defaults: ["F2"] },
  "photo.hdr": { label: "Merge the selection to HDR", defaults: ["Shift+H"] },
  "photo.panorama": { label: "Merge the selection to a panorama", defaults: ["Shift+M"] },
  "app.help": { label: "Keyboard shortcuts", defaults: ["?"] },
} as const satisfies Record<string, { label: string; defaults: readonly string[] }>;

export type ShortcutId = keyof typeof SHORTCUT_ACTIONS;
export const SHORTCUT_IDS = Object.keys(SHORTCUT_ACTIONS) as ShortcutId[];

/** Combinations per command; overrides replace a command's defaults completely. */
export type Keymap = Record<ShortcutId, string[]>;
export type KeymapOverrides = Partial<Record<ShortcutId, string[]>>;

export interface KeyLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

const MODIFIER_KEYS = new Set(["Control", "Meta", "Shift", "Alt", "AltGraph", "CapsLock", "OS"]);

/** The combination of a key event, or null for a lone modifier key. */
export function comboFromEvent(e: KeyLike): string | null {
  if (MODIFIER_KEYS.has(e.key) || e.key === "Dead" || e.key === "Unidentified") return null;
  const single = e.key.length === 1;
  const letter = single && /\p{L}/u.test(e.key);
  const key = e.key === " " ? "Space" : single ? e.key.toUpperCase() : e.key;
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push("Mod");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey && (letter || !single)) parts.push("Shift");
  parts.push(key);
  return parts.join("+");
}

/** Display text for a combination on this platform. */
export function formatCombo(combo: string, mac = false): string {
  return combo
    .split("+")
    .map((part, i, all) => {
      if (i === all.length - 1) {
        const names: Record<string, string> = { ArrowLeft: "←", ArrowRight: "→", ArrowUp: "↑", ArrowDown: "↓", Backspace: "⌫" };
        return names[part] ?? part;
      }
      if (part === "Mod") return mac ? "⌘" : "Ctrl";
      if (part === "Alt") return mac ? "⌥" : "Alt";
      return mac ? "⇧" : "Shift";
    })
    .join(mac ? "" : "+");
}

/**
 * The combinations of every command. A user's own assignment wins over a default: a default
 * combination that the user gave to another command is dropped (this matters when a new version
 * adds a default the user had already taken).
 */
export function resolveKeymap(overrides: KeymapOverrides = {}): Keymap {
  const claimed = new Set(SHORTCUT_IDS.flatMap((id) => (Array.isArray(overrides[id]) ? overrides[id]! : [])));
  return Object.fromEntries(
    SHORTCUT_IDS.map((id) => [
      id,
      Array.isArray(overrides[id]) ? [...overrides[id]!] : SHORTCUT_ACTIONS[id].defaults.filter((combo) => !claimed.has(combo)),
    ]),
  ) as Keymap;
}

/** The command a combination triggers, if any. */
export function commandFor(keymap: Keymap, combo: string): ShortcutId | null {
  for (const id of SHORTCUT_IDS) if (keymap[id].includes(combo)) return id;
  return null;
}

/**
 * Assigns a combination to a command. A command that already used it loses it (one key, one
 * command); the returned `taken` names that command so the UI can say so.
 */
export function assignCombo(overrides: KeymapOverrides, id: ShortcutId, combo: string): { overrides: KeymapOverrides; taken: ShortcutId | null } {
  const keymap = resolveKeymap(overrides);
  const taken = commandFor(keymap, combo);
  const next: KeymapOverrides = { ...overrides };
  if (taken && taken !== id) next[taken] = keymap[taken].filter((c) => c !== combo);
  if (!keymap[id].includes(combo)) next[id] = [...keymap[id], combo];
  return { overrides: next, taken: taken === id ? null : taken };
}

export function removeCombo(overrides: KeymapOverrides, id: ShortcutId, combo: string): KeymapOverrides {
  return { ...overrides, [id]: resolveKeymap(overrides)[id].filter((c) => c !== combo) };
}

/**
 * Restores a command's default combinations. Like assigning, a default that another command now
 * uses is taken away from that command, so one key never triggers two commands.
 */
export function resetCommandCombos(overrides: KeymapOverrides, id: ShortcutId): KeymapOverrides {
  const next: KeymapOverrides = { ...overrides };
  delete next[id];
  const keymap = resolveKeymap(overrides);
  for (const combo of SHORTCUT_ACTIONS[id].defaults) {
    const owner = commandFor(keymap, combo);
    if (owner && owner !== id) next[owner] = resolveKeymap(next)[owner].filter((c) => c !== combo);
  }
  return next;
}

/** Keeps only known commands with string combinations (for stored data). */
export function sanitizeOverrides(input: unknown): KeymapOverrides {
  if (!input || typeof input !== "object") return {};
  const out: KeymapOverrides = {};
  for (const [id, combos] of Object.entries(input)) {
    if (Object.hasOwn(SHORTCUT_ACTIONS, id) && Array.isArray(combos)) {
      out[id as ShortcutId] = [...new Set(combos.filter((c): c is string => typeof c === "string" && c.length > 0))];
    }
  }
  return out;
}
