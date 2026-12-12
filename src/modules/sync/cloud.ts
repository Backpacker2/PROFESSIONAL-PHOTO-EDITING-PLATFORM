import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * The Supabase project the app syncs with, from the build's environment. Without it the app
 * works as before, on this device only, and shows no cloud features.
 */
export interface CloudConfig {
  url: string;
  anonKey: string;
}

export function cloudConfig(): CloudConfig | null {
  // Written out in full: Next.js puts NEXT_PUBLIC_ values into the browser build only like this.
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  return url && anonKey ? { url, anonKey } : null;
}

let client: SupabaseClient | null = null;

/** A request that gets no answer in this time fails (a sync must not hang on a dead connection). */
const REQUEST_TIMEOUT_MS = 60_000;

const fetchWithTimeout: typeof fetch = (input, init) => {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  return fetch(input, { ...init, signal });
};

/** The app's Supabase client (one per page; it keeps the sign-in in local storage). */
export function cloudClient(): SupabaseClient | null {
  const config = cloudConfig();
  if (!config) return null;
  client ??= createClient(config.url, config.anonKey, {
    auth: { persistSession: true, autoRefreshToken: true },
    global: { fetch: fetchWithTimeout },
  });
  return client;
}
