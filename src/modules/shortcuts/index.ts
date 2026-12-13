/**
 * Public API of the shortcuts module: what the app's components, state and shared helpers use.
 * Components, state and src/lib import modules only through this file (enforced by ESLint);
 * modules and workers import each other's files directly, which keeps worker bundles small
 * and avoids import cycles between modules.
 */
export { SHORTCUT_ACTIONS, SHORTCUT_IDS, assignCombo, comboFromEvent, commandFor, formatCombo, removeCombo, resetCommandCombos, resolveKeymap, sanitizeOverrides } from "./keymap";
export type { Keymap, KeymapOverrides, ShortcutId } from "./keymap";
