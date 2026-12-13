"use client";

import { create } from "zustand";
import type { Session } from "@supabase/supabase-js";
import { cloudClient, cloudConfig } from "@/modules/sync";
import { AccountMismatchError, switchAccount, syncAs, type SyncAccount, type SyncReport } from "@/modules/sync";
import { idbLocal } from "@/modules/sync";
import { idbOriginals } from "@/modules/sync";
import { idbPreviews } from "@/modules/sync";
import { syncOriginals, type OriginalsRemote, type OriginalsReport } from "@/modules/sync";
import { syncPreviews, type PreviewsReport } from "@/modules/sync";
import { signedInOnly } from "@/modules/sync";
import { supabaseOriginals } from "@/modules/sync";
import { supabasePreviews } from "@/modules/sync";
import { supabaseRemote } from "@/modules/sync";
import { useCatalog } from "./catalogStore";
import { getDb } from "./db";
import { useDevelop } from "./developStore";
import { useExport } from "./exportStore";
import { setOriginalSource } from "./originals";
import { usePlan } from "./planStore";
import { forgetPreviews } from "./thumbnails";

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
  lastSync: { at: number; report: CloudReport } | null;
  /** The last sign-in or sync failure, shown until the next attempt. */
  error: string | null;
  /** Information for the user (e.g. "check your email", "another tab is syncing"). */
  notice: string | null;
  /** The account this catalog syncs with, when another one is signed in (nothing was synced). */
  mismatch: SyncAccount | null;
  /** Whether syncs upload original files (on plans that store them); a choice of this browser. */
  uploadOriginals: boolean;
  setUploadOriginals(on: boolean): void;

  /** Restores a saved sign-in and follows sign-in changes (call once, in the browser). */
  init(): void;
  signIn(email: string, password: string): Promise<boolean>;
  signUp(email: string, password: string): Promise<boolean>;
  signOut(): Promise<void>;
  syncNow(): Promise<CloudReport | null>;
  /** Syncs this catalog with the signed-in account from now on (see `switchAccount`). */
  switchToSignedIn(): Promise<CloudReport | null>;
}

/** What a sync did: the records (catalog, edits, albums, presets, settings), previews and originals. */
export interface CloudReport extends SyncReport {
  previews: PreviewsReport;
  originals: OriginalsReport;
}

const UPLOAD_ORIGINALS_KEY = "pep-upload-originals";

function readUploadOriginals(): boolean {
  try {
    return typeof localStorage === "undefined" || localStorage.getItem(UPLOAD_ORIGINALS_KEY) !== "false";
  } catch {
    return true;
  }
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
  mismatch: null,
  uploadOriginals: readUploadOriginals(),

  setUploadOriginals(on) {
    try {
      localStorage.setItem(UPLOAD_ORIGINALS_KEY, String(on));
    } catch {
      // kept for this page only
    }
    set({ uploadOriginals: on });
  },

  init() {
    const client = cloudClient();
    if (!client || initialized) return;
    initialized = true;
    // Originals this device lacks come from the cloud of the account this catalog syncs with.
    setOriginalSource(async (photo) => {
      // Right after a page load the saved sign-in is still being restored.
      await restored.catch(() => undefined);
      const user = get().user;
      const bound = await idbLocal(await getDb()).account();
      if (!bound) return null; // never synced: nothing of this catalog is in a cloud
      if (bound.id !== user?.id) {
        throw new Error(`The original file of ${photo.fileName} is not on this device. If it is in the cloud, sign in with ${bound.email} to download it.`);
      }
      return supabaseOriginals(client, user.id).download(photo.virtualCopyOf ?? photo.id);
    });
    const restored = client.auth.getSession().then(({ data }) => set({ user: userOf(data.session) }));
    client.auth.onAuthStateChange((_event, session) => {
      const user = userOf(session);
      // Another account's sync results are not this one's.
      if (user?.id !== get().user?.id) {
        set({ lastSync: null, mismatch: null });
        usePlan.getState().clear();
      }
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
    set({ user: null, lastSync: null, error: null, notice: null, mismatch: null });
    usePlan.getState().clear();
  },

  syncNow: () => sync(false),
  switchToSignedIn: () => sync(true),
}));

/**
 * Syncs the catalog with the signed-in account; with `switching`, first binds the catalog to
 * that account (see `switchAccount`), inside the same lock so no other tab syncs in between.
 */
async function sync(switching: boolean): Promise<CloudReport | null> {
  const get = useSync.getState;
  const set = useSync.setState;
  const client = cloudClient();
  const user = get().user;
  if (!client || !user || get().syncing) return null;
  const account: SyncAccount = { id: user.id, email: user.email };
  set({ syncing: true, error: null, notice: null, mismatch: null });
  try {
    const stillSignedIn = () => get().user?.id === account.id;
    const run = async (): Promise<CloudReport> => {
      const db = await getDb();
      if (switching) await switchAccount(idbLocal(db), account);
      const records = await syncAs(idbLocal(db), supabaseRemote(client), account, stillSignedIn);
      // Then the previews, which follow the edits just synced.
      const previews = await syncPreviews(idbPreviews(db, forgetPreviews), signedInOnly(supabasePreviews(client, account.id), stillSignedIn));
      // Then the originals (uploads only: another device downloads one when it needs it).
      const originals = await syncOriginals(idbOriginals(db), signedInOnly<OriginalsRemote>(supabaseOriginals(client, account.id), stillSignedIn), {
        upload: get().uploadOriginals,
      });
      return { ...records, previews, originals };
    };
    // One tab at a time: two syncs of one catalog would compare against each other's writes.
    const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
    const report = locks ? await locks.request(SYNC_LOCK, { ifAvailable: true }, (lock) => (lock ? run() : null)) : await run();
    if (!report) {
      set({ notice: "Another tab is syncing this catalog. Try again when it is done." });
      return null;
    }
    set({ lastSync: { at: Date.now(), report } });
    return report;
  } catch (error) {
    if (error instanceof AccountMismatchError) set({ mismatch: error.boundTo });
    else set({ error: (error as Error).message || String(error) });
    return null;
  } finally {
    // Show what the sync changed: the library, the photo open in Develop and the export presets.
    const exportStore = useExport.getState();
    await Promise.all([useCatalog.getState().reload(), useDevelop.getState().reloadEdit(), exportStore.loaded ? exportStore.load() : undefined]).catch(() => undefined);
    set({ syncing: false });
  }
}
