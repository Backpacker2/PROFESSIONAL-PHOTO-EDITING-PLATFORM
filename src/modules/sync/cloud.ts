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

/** The app's Supabase client (one per page; it keeps the sign-in in local storage). */
export function cloudClient(): SupabaseClient | null {
  const config = cloudConfig();
  if (!config) return null;
  client ??= createClient(config.url, config.anonKey, { auth: { persistSession: true, autoRefreshToken: true } });
  return client;
}
