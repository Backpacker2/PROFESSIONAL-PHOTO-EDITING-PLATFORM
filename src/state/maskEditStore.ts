"use client";

import { create } from "zustand";
import { createId } from "@/lib/id";
import { COMPONENT_LABELS, newComponent, newMask, type ComponentMode, type ComponentType, type Mask, type MaskComponent } from "@/modules/develop/masks";
import { cloneSettings } from "@/modules/develop/settings";
import { useDevelop } from "./developStore";

/** Brush tool settings (not part of the edit until a stroke is painted). */
export interface BrushTool {
  /** Fraction of the long side. */
  size: number;
  feather: number;
  flow: number;
  density: number;
  erase: boolean;
}

/** Develop's mask editing state: which mask/component is being edited and the tool settings. */
interface MaskEditState {
  maskId: string | null;
  componentId: string | null;
  /** Show the selected mask as a red overlay on the photo. */
  overlay: boolean;
  brush: BrushTool;
  /** Waiting for a click on the photo to sample the colour of a colour-range component. */
  picking: boolean;
  /** The last brush stroke hit the photo's brush limit (see MAX_BRUSH_COST). */
  brushLimit: boolean;
  select(maskId: string | null, componentId?: string | null): void;
  setOverlay(on: boolean): void;
  setBrush(patch: Partial<BrushTool>): void;
  setPicking(on: boolean): void;
  setBrushLimit(on: boolean): void;
}

export const useMaskEdit = create<MaskEditState>((set) => ({
  maskId: null,
  componentId: null,
  overlay: true,
  brush: { size: 0.04, feather: 0.5, flow: 1, density: 1, erase: false },
  picking: false,
  brushLimit: false,
  select: (maskId, componentId = null) => set({ maskId, componentId, picking: false, brushLimit: false }),
  setOverlay: (overlay) => set({ overlay }),
  setBrush: (patch) => set((s) => ({ brush: { ...s.brush, ...patch } })),
  setPicking: (picking) => set({ picking }),
  setBrushLimit: (brushLimit) => set({ brushLimit }),
}));

// A different photo starts without a selected mask.
useDevelop.subscribe((s, prev) => {
  if (s.photo?.id !== prev.photo?.id) useMaskEdit.getState().select(null);
});

// ---------------------------------------------------------------------------------------------
// Edits of the mask list. Each records one history step in Develop.

function masksNow(): Mask[] {
  return useDevelop.getState().settings?.masks ?? [];
}

/** Replaces the mask list and records a history step. */
export function commitMasks(masks: Mask[], label: string): Promise<void> {
  const settings = useDevelop.getState().settings;
  if (!settings) return Promise.resolve();
  const next = cloneSettings(settings);
  next.masks = masks;
  return useDevelop.getState().apply(next, label);
}

/** Replaces the mask list without a history step (while dragging or painting). */
export function changeMasks(masks: Mask[]): void {
  useDevelop.getState().change("masks", masks);
}

export function updateMask(maskId: string, update: (m: Mask) => Mask): Mask[] {
  return masksNow().map((m) => (m.id === maskId ? update(m) : m));
}

export function updateComponent(maskId: string, componentId: string, update: (c: MaskComponent) => MaskComponent): Mask[] {
  return updateMask(maskId, (m) => ({ ...m, components: m.components.map((c) => (c.id === componentId ? update(c) : c)) }));
}

export async function addMask(type: ComponentType): Promise<void> {
  const masks = masksNow();
  const component = newComponent(type, createId());
  const mask = newMask(createId(), `Mask ${masks.length + 1}`, component);
  await commitMasks([...masks, mask], `Add mask: ${COMPONENT_LABELS[type]}`);
  useMaskEdit.getState().select(mask.id, component.id);
  if (type === "color") useMaskEdit.getState().setPicking(true);
}

export async function addComponent(maskId: string, type: ComponentType, mode: ComponentMode): Promise<void> {
  const component = newComponent(type, createId(), mode);
  await commitMasks(updateMask(maskId, (m) => ({ ...m, components: [...m.components, component] })), `Mask: ${mode} ${COMPONENT_LABELS[type].toLowerCase()}`);
  useMaskEdit.getState().select(maskId, component.id);
  if (type === "color") useMaskEdit.getState().setPicking(true);
}

export async function removeMask(maskId: string): Promise<void> {
  await commitMasks(
    masksNow().filter((m) => m.id !== maskId),
    "Delete mask",
  );
  if (useMaskEdit.getState().maskId === maskId) useMaskEdit.getState().select(null);
}

export async function removeComponent(maskId: string, componentId: string): Promise<void> {
  await commitMasks(updateMask(maskId, (m) => ({ ...m, components: m.components.filter((c) => c.id !== componentId) })), "Mask: remove part");
  if (useMaskEdit.getState().componentId === componentId) useMaskEdit.getState().select(maskId, null);
}

export async function duplicateMask(maskId: string): Promise<void> {
  const masks = masksNow();
  const source = masks.find((m) => m.id === maskId);
  if (!source) return;
  const copy: Mask = {
    ...structuredClone(source),
    id: createId(),
    name: `${source.name} copy`,
    components: source.components.map((c) => ({ ...structuredClone(c), id: createId() })),
  };
  await commitMasks([...masks, copy], "Duplicate mask");
  useMaskEdit.getState().select(copy.id);
}
