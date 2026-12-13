/**
 * Public API of the sync module: what the app's components, state and shared helpers use.
 * Components, state and src/lib import modules only through this file (enforced by ESLint);
 * modules and workers import each other's files directly, which keeps worker bundles small
 * and avoids import cycles between modules.
 */
export { cloudClient, cloudConfig } from "./cloud";
export { AccountMismatchError, switchAccount, syncAs } from "./engine";
export type { SyncAccount, SyncReport } from "./engine";
export { idbLocal } from "./idbLocal";
export { idbOriginals, storeDownloadedOriginal } from "./idbOriginals";
export { idbPreviews } from "./idbPreviews";
export { mergeEditDocuments } from "./merge";
export { syncOriginals } from "./originals";
export type { OriginalsRemote, OriginalsReport } from "./originals";
export { syncPreviews } from "./previews";
export type { PreviewsReport } from "./previews";
export { signedInOnly } from "./signedIn";
export { supabaseOriginals } from "./supabaseOriginals";
export { supabasePreviews } from "./supabasePreviews";
export { supabaseRemote } from "./supabaseRemote";
