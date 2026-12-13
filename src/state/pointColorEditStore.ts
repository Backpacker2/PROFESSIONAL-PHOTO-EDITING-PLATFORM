"use client";

import { create } from "zustand";
import { createId } from "@/lib/id";
import { cloneSettings, MAX_POINT_COLORS, newPointColor, pickedToWorkingHsv, type PointColor } from "@/modules/develop";
import { useDevelop } from "./developStore";

/**
 * Point Color editing in Develop: whether the next click on the photo picks a colour, and which
 * swatch the sliders edit.
 */
interface PointColorEditState {
  picking: boolean;
  selectedId: string | null;
  setPicking(on: boolean): void;
  select(id: string | null): void;
}

export const usePointColorEdit = create<PointColorEditState>((set) => ({
  picking: false,
  selectedId: null,
  setPicking: (picking) => set({ picking }),
  select: (selectedId) => set({ selectedId }),
}));

// Another photo starts without a pick in progress; a removed swatch (undo) is no longer selected.
useDevelop.subscribe((s, prev) => {
  const { selectedId } = usePointColorEdit.getState();
  if (s.photo?.id !== prev.photo?.id) usePointColorEdit.setState({ picking: false, selectedId: null });
  else if (selectedId && s.settings !== prev.settings && !s.settings?.pointColors.some((p) => p.id === selectedId)) {
    usePointColorEdit.setState({ selectedId: null });
  }
});

export function pointColorsNow(): PointColor[] {
  return useDevelop.getState().settings?.pointColors ?? [];
}

/** Replaces the swatch list and records a history step. */
function commitPointColors(list: PointColor[], label: string): Promise<void> {
  const settings = useDevelop.getState().settings;
  if (!settings) return Promise.resolve();
  const next = cloneSettings(settings);
  next.pointColors = list;
  return useDevelop.getState().apply(next, label);
}

/** Adds a swatch for a colour picked from the screen (8-bit sRGB) and selects it. */
export async function addPointColor(rgb: readonly [number, number, number]): Promise<void> {
  usePointColorEdit.getState().setPicking(false);
  const list = pointColorsNow();
  if (list.length >= MAX_POINT_COLORS) return;
  const swatch = newPointColor(createId(), pickedToWorkingHsv(rgb));
  await commitPointColors([...list, swatch], "Point color: add");
  usePointColorEdit.getState().select(swatch.id);
}

export function withPointColor(id: string, patch: Partial<PointColor>): PointColor[] {
  return pointColorsNow().map((p) => (p.id === id ? { ...p, ...patch } : p));
}

/** Changes a swatch without a history step (while a slider is dragged). */
export function changePointColors(list: PointColor[]): void {
  useDevelop.getState().change("pointColors", list);
}

export function savePointColors(list: PointColor[], label: string): Promise<void> {
  return commitPointColors(list, label);
}

export async function removePointColor(id: string): Promise<void> {
  await commitPointColors(
    pointColorsNow().filter((p) => p.id !== id),
    "Point color: delete",
  );
}
