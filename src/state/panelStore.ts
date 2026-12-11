"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";

/**
 * Which panel sections are expanded, and which are pinned by the active workspace (pinned
 * sections are always expanded). Remembered across sessions.
 */
interface PanelState {
  open: Record<string, boolean>;
  pinned: string[];
  toggle(id: string): void;
  /** Applies a workspace: the listed sections are expanded, the other listed ones collapsed. */
  applyLayout(sectionIds: readonly string[], expanded: readonly string[], pinned: readonly string[]): void;
}

/** Sections expanded on first use. */
const DEFAULT_OPEN = new Set(["histogram", "basic", "sources", "folders", "albums", "info", "presets", "history", "snapshots"]);

export const usePanels = create<PanelState>()(
  persist(
    (set) => ({
      open: {},
      pinned: [],
      toggle: (id) => set((s) => (s.pinned.includes(id) ? s : { open: { ...s.open, [id]: !(s.open[id] ?? DEFAULT_OPEN.has(id)) } })),
      applyLayout: (sectionIds, expanded, pinned) =>
        set((s) => ({
          open: { ...s.open, ...Object.fromEntries(sectionIds.map((id) => [id, expanded.includes(id)])) },
          pinned: [...pinned],
        })),
    }),
    { name: "pep-panels", version: 1 },
  ),
);

/** Hook returning [open, toggle, pinned] for one section. */
export function useSection(id: string): [boolean, () => void, boolean] {
  const pinned = usePanels((s) => s.pinned.includes(id));
  const open = usePanels((s) => s.open[id] ?? DEFAULT_OPEN.has(id));
  const toggle = usePanels((s) => s.toggle);
  return [pinned || open, () => toggle(id), pinned];
}
