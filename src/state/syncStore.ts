"use client";

import { create } from "zustand";
import type { Session } from "@supabase/supabase-js";
import { cloudClient, cloudConfig } from "@/modules/sync/cloud";
import { sync, type SyncReport } from "@/modules/sync/engine";
import { idbLocal } from "@/modules/sync/idbLocal";
import { supabaseRemote } from "@/modules/sync/supabaseRemote";
import { useCatalog } from "./catalogStore";
import { getDb } from "./db";
import { useDevelop } from "./developStore";

/**
 * Cloud account and sync. Signing in syncs once; after that the user syncs with the cloud
 * button. Without a configured Supabase project (`cloudConfig`) everything here is off.
 */
interface SyncState {
  /** Whether this build has a cloud project at all. */
  available: boolean;
  /** The signed-in account, or null. */
  user: { id: string; email: string } | null;
  syncing: boolean;
  lastSync: { at: number; report: SyncReport } | null;
  /** The last sign-in or sync failure, shown until the next attempt. */
  error: string | null;
  /** Information for the user after signing up (e.g. "check your email"). */
  notice: string | null;

  /** Restores a saved sign-in and follows sign-in changes (call once, in the browser). */
  init(): void;
  signIn(email: string, password: string): Promise<boolean>;
  signUp(email: string, password: string): Promise<boolean>;
  signOut(): Promise<void>;
  syncNow(): Promise<SyncReport | null>;
}

const userOf = (session: Session | null) => (session?.user ? { id: session.user.id, email: session.user.email ?? "" } : null);

let initialized = false;

/** Web Lock held while this catalog syncs (shared by the tabs of this browser). */
const SYNC_LOCK = "photo-editing-platform/sync";

export const useSync = create<SyncState>((set, get) => ({
  available: cloudConfig() !== null,
  user: null,
  syncing: false,
  lastSync: null,
  error: null,
  notice: null,

  init() {
    const client = cloudClient();
    if (!client || initialized) return;
    initialized = true;
    void client.auth.getSession().then(({ data }) => set({ user: userOf(data.session) }));
    client.auth.onAuthStateChange((_event, session) => {
      const user = userOf(session);
      // Another account's sync results are not this one's.
      if (user?.id !== get().user?.id) set({ lastSync: null });
      set({ user });
    });
  },

  async signIn(email, password) {
    const client = cloudClient();
    if (!client) return false;
    set({ error: null, notice: null });
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    if (error) {
      set({ error: error.message });
      return false;
    }
    set({ user: userOf(data.session) });
    void get().syncNow();
    return true;
  },

  async signUp(email, password) {
    const client = cloudClient();
    if (!client) return false;
    set({ error: null, notice: null });
    const { data, error } = await client.auth.signUp({ email, password });
    if (error) {
      set({ error: error.message });
      return false;
    }
    if (!data.session) {
      // The project asks new accounts to confirm their email address first.
      set({ notice: "Check your email to confirm the account, then sign in." });
      return true;
    }
    set({ user: userOf(data.session) });
    void get().syncNow();
    return true;
  },

  async signOut() {
    const client = cloudClient();
    if (!client) return;
    await client.auth.signOut();
    set({ user: null, lastSync: null, error: null, notice: null });
  },

  async syncNow() {
    const client = cloudClient();
    if (!client || !get().user || get().syncing) return null;
    set({ syncing: true, error: null });
    try {
      const run = async () => sync(idbLocal(await getDb()), supabaseRemote(client));
      // One tab at a time: two syncs of one catalog would compare against each other's writes.
      const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
      const report = locks ? await locks.request(SYNC_LOCK, { ifAvailable: true }, (lock) => (lock ? run() : null)) : await run();
      if (!report) {
        set({ error: "Another tab is syncing this catalog. Try again when it is done." });
        return null;
      }
      set({ lastSync: { at: Date.now(), report } });
      return report;
    } catch (error) {
      set({ error: (error as Error).message || String(error) });
      return null;
    } finally {
      // Show what the sync changed: the library, and the photo open in Develop.
      await Promise.all([useCatalog.getState().reload(), useDevelop.getState().reloadEdit()]).catch(() => undefined);
      set({ syncing: false });
    }
  },
}));
