"use client";

import { create } from "zustand";
import { createId } from "@/lib/id";
import { fitsBudget, hasSource, MAX_RETOUCH_AREA, newSpot, retouchArea, spotCost, SPOT_LABELS, type RetouchSpot, type SpotKind } from "@/modules/develop/retouch";
import { findSpotSource } from "@/modules/develop/pipeline/retouchOps";
import { cloneSettings } from "@/modules/develop/settings";
import { useDevelop } from "./developStore";
import { useMaskEdit } from "./maskEditStore";

/** Settings for new spots (not part of the edit until a spot is placed). */
export interface SpotTool {
  kind: SpotKind;
  /** Fraction of the long side. */
  radius: number;
  feather: number;
  opacity: number;
}

/** Develop's spot removal state: whether the tool is on, its settings and the selected spot. */
interface RetouchEditState {
  /** The tool is on: clicks on the photo place spots, and the spots are drawn. */
  active: boolean;
  tool: SpotTool;
  selectedId: string | null;
  /**
   * The last spot did not fit in the photo's spot budget (MAX_RETOUCH_AREA). Cleared as soon as
   * a spot of the tool's size fits again (spots deleted or made smaller, a smaller tool).
   */
  limit: boolean;
  setActive(on: boolean): void;
  setTool(patch: Partial<SpotTool>): void;
  select(id: string | null): void;
}

export const useRetouchEdit = create<RetouchEditState>((set) => ({
  active: false,
  tool: { kind: "heal", radius: 0.02, feather: 30, opacity: 100 },
  selectedId: null,
  limit: false,
  setActive: (active) => {
    // The photo has room for one editing overlay: masks or spots.
    if (active) useMaskEdit.getState().select(null);
    set({ active, selectedId: null, limit: false });
  },
  setTool: (patch) =>
    set((s) => {
      const tool = { ...s.tool, ...patch };
      return { tool, limit: s.limit && !toolSpotFits(tool.kind, tool.radius) };
    }),
  select: (selectedId) => set({ selectedId }),
}));

// Selecting a mask turns the spot tool off; a different photo starts without it.
useMaskEdit.subscribe((s, prev) => {
  if (s.maskId && s.maskId !== prev.maskId && useRetouchEdit.getState().active) useRetouchEdit.getState().setActive(false);
});
useDevelop.subscribe((s, prev) => {
  const { selectedId, select } = useRetouchEdit.getState();
  if (s.photo?.id !== prev.photo?.id) select(null);
  // The selected spot was removed (undo, history): nothing is selected any more.
  else if (selectedId && s.settings !== prev.settings && !s.settings?.retouch.some((spot) => spot.id === selectedId)) select(null);
  const { limit, tool } = useRetouchEdit.getState();
  if (limit && s.settings?.retouch !== prev.settings?.retouch && toolSpotFits(tool.kind, tool.radius)) useRetouchEdit.setState({ limit: false });
});

/** A new spot of this kind and radius fits in the open photo's spot budget. */
function toolSpotFits(kind: SpotKind, radius: number): boolean {
  return fitsBudget(retouchArea(spotsNow()) + spotCost(kind, radius));
}

// ---------------------------------------------------------------------------------------------
// Edits of the spot list. Each records one history step in Develop.

export function spotsNow(): RetouchSpot[] {
  return useDevelop.getState().settings?.retouch ?? [];
}

/** Replaces the spot list and records a history step. */
export function commitSpots(spots: RetouchSpot[], label: string): Promise<void> {
  const settings = useDevelop.getState().settings;
  if (!settings) return Promise.resolve();
  const next = cloneSettings(settings);
  next.retouch = spots;
  return useDevelop.getState().apply(next, label);
}

/** Replaces the spot list without a history step (while dragging). */
export function changeSpots(spots: RetouchSpot[]): void {
  useDevelop.getState().change("retouch", spots);
}

export function updateSpot(id: string, patch: Partial<RetouchSpot>): RetouchSpot[] {
  return spotsNow().map((s) => (s.id === id ? { ...s, ...patch } : s));
}

/** Source position chosen automatically from the open photo (or next to the spot without one). */
function autoSource(x: number, y: number, radius: number): { sx: number; sy: number } {
  const image = useDevelop.getState().source?.image;
  if (!image) return { sx: Math.min(1, x + radius * 2.5), sy: y };
  return findSpotSource(image, x, y, radius);
}

/** Places a spot of the tool's kind at image position (x, y). */
export async function addSpot(x: number, y: number): Promise<void> {
  const { tool } = useRetouchEdit.getState();
  const { sx, sy } = hasSource(tool.kind) ? autoSource(x, y, tool.radius) : { sx: x, sy: y };
  const spot: RetouchSpot = { ...newSpot(tool.kind, createId(), x, y, tool.radius, sx, sy), feather: tool.feather, opacity: tool.opacity };
  const fits = fitsBudget(retouchArea([...spotsNow(), spot]));
  useRetouchEdit.setState({ limit: !fits });
  if (!fits) return;
  await commitSpots([...spotsNow(), spot], `Spot removal: add ${SPOT_LABELS[tool.kind].toLowerCase()}`);
  useRetouchEdit.getState().select(spot.id);
}

/** Picks a new source for a heal or clone spot automatically. */
export async function findNewSource(id: string): Promise<void> {
  const spot = spotsNow().find((s) => s.id === id);
  if (!spot || !hasSource(spot.kind)) return;
  await commitSpots(updateSpot(id, autoSource(spot.x, spot.y, spot.radius)), "Spot removal: new source");
}

export async function removeSpot(id: string): Promise<void> {
  await commitSpots(
    spotsNow().filter((s) => s.id !== id),
    "Spot removal: delete",
  );
  if (useRetouchEdit.getState().selectedId === id) useRetouchEdit.getState().select(null);
}

export async function clearSpots(): Promise<void> {
  await commitSpots([], "Spot removal: clear all");
  useRetouchEdit.getState().select(null);
}

/** Largest radius `spot` can get within the photo's spot budget. */
export function maxRadiusFor(spot: RetouchSpot | null): number {
  const others = retouchArea(spotsNow().filter((s) => s.id !== spot?.id));
  return Math.sqrt(Math.max(0, MAX_RETOUCH_AREA - others) / Math.PI);
}
