"use client";

import dynamic from "next/dynamic";

/**
 * The editor depends on browser-only APIs (IndexedDB, WebGL, File System), so it is
 * rendered on the client only. The server sends this lightweight placeholder.
 */
export const ClientApp = dynamic(() => import("./AppShell").then((m) => m.AppShell), {
  ssr: false,
  loading: () => <div className="flex h-full items-center justify-center text-sm text-dim">Loading editor…</div>,
});
