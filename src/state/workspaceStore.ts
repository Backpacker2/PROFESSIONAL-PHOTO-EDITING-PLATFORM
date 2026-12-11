"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import { createId } from "@/lib/id";
import {
  BUILT_IN_WORKSPACES,
  DEFAULT_WORKSPACE_ID,
  normalizeWorkspace,
  PANEL_IDS,
  sectionsOf,
  type Workspace,
} from "@/modules/workspace/workspaces";
import { usePanels } from "./panelStore";
import { useView } from "./viewStore";

/** Active workspace and the user's own workspaces (stored in the browser). */
interface WorkspaceState {
  activeId: string;
  custom: Workspace[];
  /** Applies a workspace's layout: columns, widths, filmstrip, expanded and pinned panels. */
  apply(id: string): void;
  /** Saves a custom workspace (a built-in one is saved as a new copy). Returns the saved one. */
  save(workspace: Workspace): Workspace;
  remove(id: string): void;
}

export function allWorkspaces(custom: Workspace[]): Workspace[] {
  return [...BUILT_IN_WORKSPACES, ...custom];
}

export const useWorkspaces = create<WorkspaceState>()(
  persist(
    (set, get) => ({
      activeId: DEFAULT_WORKSPACE_ID,
      custom: [],

      apply(id) {
        const w = allWorkspaces(get().custom).find((x) => x.id === id);
        if (!w) return;
        useView.setState({ leftOpen: w.leftOpen, rightOpen: w.rightOpen, filmstripOpen: w.filmstripOpen, leftWidth: w.leftWidth, rightWidth: w.rightWidth });
        usePanels.getState().applyLayout(sectionsOf(PANEL_IDS), sectionsOf(w.expanded), sectionsOf(w.pinned));
        set({ activeId: id });
      },

      save(workspace) {
        const saved = normalizeWorkspace({ ...workspace, id: workspace.builtIn ? createId() : workspace.id, builtIn: false });
        set((s) => ({
          custom: s.custom.some((w) => w.id === saved.id) ? s.custom.map((w) => (w.id === saved.id ? saved : w)) : [...s.custom, saved],
        }));
        get().apply(saved.id);
        return saved;
      },

      remove(id) {
        set((s) => ({ custom: s.custom.filter((w) => w.id !== id) }));
        if (get().activeId === id) get().apply(DEFAULT_WORKSPACE_ID);
      },
    }),
    {
      name: "pep-workspaces",
      version: 1,
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<WorkspaceState>;
        const custom = (Array.isArray(p.custom) ? p.custom : []).filter((w) => w && typeof w.id === "string").map((w) => normalizeWorkspace(w));
        const activeId = allWorkspaces(custom).some((w) => w.id === p.activeId) ? p.activeId! : DEFAULT_WORKSPACE_ID;
        return { ...current, custom, activeId };
      },
    },
  ),
);

/** The active workspace (falls back to the default). */
export function useActiveWorkspace(): Workspace {
  const activeId = useWorkspaces((s) => s.activeId);
  const custom = useWorkspaces((s) => s.custom);
  return allWorkspaces(custom).find((w) => w.id === activeId) ?? BUILT_IN_WORKSPACES[0];
}

/** The current on-screen layout captured into a workspace (columns and panels from `base`). */
export function captureLayout(base: Workspace): Workspace {
  const view = useView.getState();
  const panels = usePanels.getState();
  const placed = [...base.left, ...base.right];
  return {
    ...base,
    leftOpen: view.leftOpen,
    rightOpen: view.rightOpen,
    filmstripOpen: view.filmstripOpen,
    leftWidth: view.leftWidth,
    rightWidth: view.rightWidth,
    expanded: placed.filter((id) => panels.open[id] ?? base.expanded.includes(id)),
  };
}
