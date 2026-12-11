"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { PhotoFilter, SortKey } from "@/modules/catalog/query";

export type AppModule = "library" | "develop";
export type LibraryView = "grid" | "list" | "loupe" | "compare";
/** What the left panel's source list currently shows. */
export type Source =
  | { kind: "all" }
  | { kind: "recent" }
  | { kind: "favorites" }
  | { kind: "trash" }
  | { kind: "folder"; folder: string }
  | { kind: "album"; albumId: string }
  /** The photo set of a running workflow step (cull/develop), so navigation stays inside it. */
  | { kind: "workflow"; name: string; photoIds: string[] };

interface ViewState {
  module: AppModule;
  libraryView: LibraryView;
  source: Source;
  filter: PhotoFilter;
  sort: SortKey;
  descending: boolean;
  /** Thumbnail edge length in the grid, in CSS pixels. */
  gridSize: number;
  /** Selected photo ids, in selection order. */
  selection: string[];
  /** The photo shown in loupe/develop and highlighted in the filmstrip. */
  activeId: string | null;
  /** Second photo for compare view. */
  compareId: string | null;
  leftOpen: boolean;
  rightOpen: boolean;
  filmstripOpen: boolean;
  leftWidth: number;
  rightWidth: number;
  /** Develop: show the unedited photo. */
  showBefore: boolean;

  setModule(module: AppModule): void;
  setLibraryView(view: LibraryView): void;
  setSource(source: Source): void;
  setFilter(patch: Partial<PhotoFilter>): void;
  clearFilter(): void;
  setSort(sort: SortKey, descending?: boolean): void;
  setGridSize(size: number): void;
  /** Replace, toggle (ctrl/cmd) or extend (shift) the selection, like desktop file managers. */
  select(id: string, mode: "replace" | "toggle" | "range", orderedIds?: string[]): void;
  selectAll(ids: string[]): void;
  setActive(id: string | null): void;
  setCompare(id: string | null): void;
  togglePanel(panel: "left" | "right" | "filmstrip"): void;
  setPanelWidth(panel: "left" | "right", width: number): void;
  setShowBefore(value: boolean): void;
}

export const PANEL_MIN_WIDTH = 220;
export const PANEL_MAX_WIDTH = 480;

export const useView = create<ViewState>()(
  persist(
    (set, get) => ({
      module: "library",
      libraryView: "grid",
      source: { kind: "all" },
      filter: {},
      sort: "captureDate",
      descending: false,
      gridSize: 168,
      selection: [],
      activeId: null,
      compareId: null,
      leftOpen: true,
      rightOpen: true,
      filmstripOpen: true,
      leftWidth: 260,
      rightWidth: 320,
      showBefore: false,

      setModule: (module) => set({ module, showBefore: false }),
      setLibraryView: (libraryView) => set({ libraryView }),
      setSource: (source) => set({ source, selection: [] }),
      setFilter: (patch) => set((s) => ({ filter: { ...s.filter, ...patch } })),
      clearFilter: () => set({ filter: {} }),
      setSort: (sort, descending) => set((s) => ({ sort, descending: descending ?? s.descending })),
      setGridSize: (gridSize) => set({ gridSize: Math.min(400, Math.max(80, gridSize)) }),

      select(id, mode, orderedIds = []) {
        const { selection, activeId } = get();
        if (mode === "replace") {
          set({ selection: [id], activeId: id });
        } else if (mode === "toggle") {
          const next = selection.includes(id) ? selection.filter((s) => s !== id) : [...selection, id];
          set({ selection: next, activeId: next.includes(id) ? id : (next[next.length - 1] ?? null) });
        } else {
          const anchor = activeId ?? selection[0] ?? id;
          const a = orderedIds.indexOf(anchor);
          const b = orderedIds.indexOf(id);
          if (a < 0 || b < 0) {
            set({ selection: [id], activeId: id });
            return;
          }
          const range = orderedIds.slice(Math.min(a, b), Math.max(a, b) + 1);
          set({ selection: range, activeId: anchor });
        }
      },
      selectAll: (ids) => set((s) => ({ selection: ids, activeId: s.activeId ?? ids[0] ?? null })),
      setActive: (activeId) =>
        set((s) => ({ activeId, selection: activeId && !s.selection.includes(activeId) ? [activeId] : s.selection })),
      setCompare: (compareId) => set({ compareId }),
      togglePanel(panel) {
        if (panel === "left") set((s) => ({ leftOpen: !s.leftOpen }));
        else if (panel === "right") set((s) => ({ rightOpen: !s.rightOpen }));
        else set((s) => ({ filmstripOpen: !s.filmstripOpen }));
      },
      setPanelWidth(panel, width) {
        const w = Math.min(PANEL_MAX_WIDTH, Math.max(PANEL_MIN_WIDTH, Math.round(width)));
        set(panel === "left" ? { leftWidth: w } : { rightWidth: w });
      },
      setShowBefore: (showBefore) => set({ showBefore }),
    }),
    {
      name: "pep-view",
      version: 1,
      // Only layout preferences survive a reload; selection and filters start fresh.
      partialize: (s) => ({
        libraryView: s.libraryView === "compare" ? "grid" : s.libraryView,
        sort: s.sort,
        descending: s.descending,
        gridSize: s.gridSize,
        leftOpen: s.leftOpen,
        rightOpen: s.rightOpen,
        filmstripOpen: s.filmstripOpen,
        leftWidth: s.leftWidth,
        rightWidth: s.rightWidth,
      }),
    },
  ),
);
