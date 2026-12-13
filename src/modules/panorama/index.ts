/**
 * Public API of the panorama module: what the app's components, state and shared helpers use.
 * Components, state and src/lib import modules only through this file (enforced by ESLint);
 * modules and workers import each other's files directly, which keeps worker bundles small
 * and avoids import cycles between modules.
 */
export { stitchInWorker } from "./panoramaTask";
export { MAX_PANORAMA_PHOTOS, MIN_PANORAMA_PHOTOS } from "./stitch";
export type { PanoramaOptions, Projection } from "./stitch";
