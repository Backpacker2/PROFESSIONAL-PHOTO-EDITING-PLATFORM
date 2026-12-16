/**
 * True in the installable app's build (Tauri; next.config.ts sets NEXT_PUBLIC_BUILD_TARGET=local):
 * everything runs on the device, so cloud sync, plans and cloud AI are left out. Read on each call
 * rather than at import so that tests can switch it; Next.js inlines the value in its builds.
 */
export function isLocalBuild(): boolean {
  return process.env.NEXT_PUBLIC_BUILD_TARGET === "local";
}
