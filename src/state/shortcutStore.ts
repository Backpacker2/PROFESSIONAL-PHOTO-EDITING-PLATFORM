"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import { assignCombo, removeCombo, resetCommandCombos, resolveKeymap, sanitizeOverrides, type Keymap, type KeymapOverrides, type ShortcutId } from "@/modules/shortcuts/keymap";

/** The user's keyboard shortcut changes (stored in the browser). */
interface ShortcutState {
  overrides: KeymapOverrides;
  keymap: Keymap;
  /** Assigns a combination; returns the command that lost it, if any. */
  assign(id: ShortcutId, combo: string): ShortcutId | null;
  remove(id: ShortcutId, combo: string): void;
  resetCommand(id: ShortcutId): void;
  resetAll(): void;
}

export const useShortcutMap = create<ShortcutState>()(
  persist(
    (set, get) => ({
      overrides: {},
      keymap: resolveKeymap(),
      assign(id, combo) {
        const { overrides, taken } = assignCombo(get().overrides, id, combo);
        set({ overrides, keymap: resolveKeymap(overrides) });
        return taken;
      },
      remove(id, combo) {
        const overrides = removeCombo(get().overrides, id, combo);
        set({ overrides, keymap: resolveKeymap(overrides) });
      },
      resetCommand(id) {
        const overrides = resetCommandCombos(get().overrides, id);
        set({ overrides, keymap: resolveKeymap(overrides) });
      },
      resetAll: () => set({ overrides: {}, keymap: resolveKeymap() }),
    }),
    {
      name: "pep-shortcuts",
      version: 1,
      partialize: (s) => ({ overrides: s.overrides }),
      merge: (persisted, current) => {
        const overrides = sanitizeOverrides((persisted as { overrides?: unknown } | undefined)?.overrides);
        return { ...current, overrides, keymap: resolveKeymap(overrides) };
      },
    },
  ),
);
