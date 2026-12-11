"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";

/** Which panel sections are expanded; remembered across sessions. */
interface PanelState {
  open: Record<string, boolean>;
  toggle(id: string): void;
  isOpen(id: string, fallback?: boolean): boolean;
}

export const usePanels = create<PanelState>()(
  persist(
    (set, get) => ({
      open: {},
      toggle: (id) => set((s) => ({ open: { ...s.open, [id]: !(s.open[id] ?? DEFAULT_OPEN.has(id)) } })),
      isOpen: (id, fallback) => get().open[id] ?? fallback ?? DEFAULT_OPEN.has(id),
    }),
    { name: "pep-panels", version: 1 },
  ),
);

/** Sections expanded on first use. */
const DEFAULT_OPEN = new Set(["histogram", "basic", "sources", "folders", "albums", "info", "presets", "history", "snapshots"]);

/** Hook returning [open, toggle] for one section. */
export function useSection(id: string): [boolean, () => void] {
  const open = usePanels((s) => s.open[id] ?? DEFAULT_OPEN.has(id));
  const toggle = usePanels((s) => s.toggle);
  return [open, () => toggle(id)];
}
