/**
 * Public API of the presets module: what the app's components, state and shared helpers use.
 * Components, state and src/lib import modules only through this file (enforced by ESLint);
 * modules and workers import each other's files directly, which keeps worker bundles small
 * and avoids import cycles between modules.
 */
export { applyPreset } from "./apply";
export { importPresetFiles } from "./import";
export type { PresetImportItem } from "./import";
export { serializePepPreset } from "./pepFormat";
export { PRESET_CATEGORIES } from "./types";
export type { CompatibilityReport, Preset, SupportLevel } from "./types";
