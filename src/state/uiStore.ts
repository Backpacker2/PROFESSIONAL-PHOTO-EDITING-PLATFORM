"use client";

import { create } from "zustand";

/** Requests to open app-level dialogs from code outside the shell (e.g. a workflow step). */
interface UiState {
  importRequests: number;
  requestImport(): void;
}

export const useUi = create<UiState>((set) => ({
  importRequests: 0,
  requestImport: () => set((s) => ({ importRequests: s.importRequests + 1 })),
}));
