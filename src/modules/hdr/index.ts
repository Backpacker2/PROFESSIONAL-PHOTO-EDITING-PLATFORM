/**
 * Public API of the hdr module: what the app's components, state and shared helpers use.
 * Components, state and src/lib import modules only through this file (enforced by ESLint);
 * modules and workers import each other's files directly, which keeps worker bundles small
 * and avoids import cycles between modules.
 */
export { mergeInWorker } from "./hdrTask";
export { MAX_HDR_PHOTOS, MIN_HDR_PHOTOS } from "./merge";
export type { DeghostAmount, HdrOptions } from "./merge";
