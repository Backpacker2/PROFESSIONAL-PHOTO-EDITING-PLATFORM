/**
 * Public API of the export module: what the app's components, state and shared helpers use.
 * Components, state and src/lib import modules only through this file (enforced by ESLint);
 * modules and workers import each other's files directly, which keeps worker bundles small
 * and avoids import cycles between modules.
 */
export { exportFileName, exportPhoto } from "./exportPhoto";
export { OUTPUT_SPACES } from "./icc";
export type { OutputSpace } from "./icc";
export { METADATA_MODES } from "./metadata";
export type { MetadataMode } from "./metadata";
export type { OutputSharpening } from "./output";
export type { ResizeMode } from "./resize";
export { BUILT_IN_EXPORT_PRESETS, DEFAULT_EXPORT_SETTINGS, EXPORT_FORMATS, effectiveBitDepth, normalizeExportSettings } from "./settings";
export type { ExportFormat, ExportPreset, ExportSettings, WatermarkPosition } from "./settings";
