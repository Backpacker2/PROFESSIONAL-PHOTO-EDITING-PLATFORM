import type { NextConfig } from "next";

/**
 * Security headers for every response. The Content Security Policy allows only this origin and
 * the configured Supabase project:
 * - scripts: 'self' and inline (Next.js inlines its bootstrap scripts; nonces would need every
 *   page rendered per request), 'wasm-unsafe-eval' for the WebAssembly decoders and AI runtime
 *   (no 'unsafe-eval' outside development);
 * - images and connections to blob: and data: URLs (previews and decoded photos live in blobs);
 * - workers from this origin and blob:; no plugins, no framing by other sites.
 *
 * One exception: LibRaw's WebAssembly build (public/vendor/libraw, run in its own Web Worker)
 * generates its JavaScript bindings with `new Function`, so its worker script alone is served with
 * the same policy plus 'unsafe-eval'. A worker runs under the policy its script was served with
 * (the modules it imports included), so this allows eval in the RAW decoder's worker only, never
 * in a page.
 */
const isDev = process.env.NODE_ENV === "development";

/**
 * Build targets:
 * - "web" (default): the hosted web app, with the optional cloud features (Supabase sync, Stripe
 *   billing routes, cloud AI) and the security headers below.
 * - "local": the installable app (Tauri, src-tauri). A static export without any cloud feature:
 *   the server-only routes (`*.web.ts` in src/app: the billing routes) are left out,
 *   the client sees NEXT_PUBLIC_BUILD_TARGET=local (src/lib/buildTarget.ts), and the Content
 *   Security Policy is set by src-tauri/tauri.conf.json instead (static files carry no headers).
 *   Selected with BUILD_TARGET=local, or automatically when the Tauri CLI runs the build (it sets
 *   TAURI_ENV_PLATFORM for its beforeDevCommand/beforeBuildCommand).
 */
const buildTarget = process.env.BUILD_TARGET === "local" || process.env.TAURI_ENV_PLATFORM ? "local" : "web";
const webOnlyPages = ["web.tsx", "web.ts"];
const supabase = process.env.NEXT_PUBLIC_SUPABASE_URL ? new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).origin : null;

const policy = (evalAllowed: boolean) =>
  [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${evalAllowed ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "font-src 'self'",
    // The Anthropic API: cloud AI suggestions (opt-in, the user's own key; src/modules/ai/cloud.ts).
    `connect-src 'self' blob: data: https://api.anthropic.com${supabase ? ` ${supabase}` : ""}`,
    "worker-src 'self' blob:",
    "media-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
];

const securityHeaderRoutes: NextConfig["headers"] = async () => [
  { source: "/((?!vendor/libraw/worker\\.js$).*)", headers: [{ key: "Content-Security-Policy", value: policy(isDev) }, ...securityHeaders] },
  // Next.js matches paths without regard to case, so /VENDOR/LIBRAW/WORKER.JS (a 404 page) would
  // match too: a page opened as a document never gets the exception. The answer depends on
  // Sec-Fetch-Dest, so caches must keep the two apart (Vary).
  {
    source: "/vendor/libraw/worker.js",
    missing: [{ type: "header", key: "sec-fetch-dest", value: "document" }],
    headers: [{ key: "Content-Security-Policy", value: policy(true) }, { key: "Vary", value: "Sec-Fetch-Dest" }, ...securityHeaders],
  },
  {
    source: "/vendor/libraw/worker.js",
    has: [{ type: "header", key: "sec-fetch-dest", value: "document" }],
    headers: [{ key: "Content-Security-Policy", value: policy(isDev) }, { key: "Vary", value: "Sec-Fetch-Dest" }, ...securityHeaders],
  },
];

const nextConfig: NextConfig = {
  env: { NEXT_PUBLIC_BUILD_TARGET: buildTarget },
  pageExtensions: buildTarget === "local" ? ["tsx", "ts"] : [...webOnlyPages, "tsx", "ts"],
  // Cache Components and Partial Prefetching are not supported by static exports.
  ...(buildTarget === "local" ? { output: "export" } : { cacheComponents: true, partialPrefetching: true }),
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  // A static export has no server to send headers (Next.js warns when they are configured).
  ...(buildTarget === "web" && { headers: securityHeaderRoutes }),
};

export default nextConfig;
