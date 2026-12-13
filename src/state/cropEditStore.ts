"use client";

import { create } from "zustand";
import type { DevelopSettings } from "@/modules/develop";
import { useDevelop } from "./developStore";
import { useMaskEdit } from "./maskEditStore";
import { useRetouchEdit } from "./retouchEditStore";
import { useView } from "./viewStore";

/**
 * Develop's crop tool: while it is on, the photo is shown uncropped with the crop box on top,
 * and the box can be dragged by its sides and corners or moved. Only one editing overlay is on
 * the photo at a time, so turning it on puts masks and spot removal aside, and either of those
 * turns it off again.
 */
interface CropEditState {
  active: boolean;
  setActive(on: boolean): void;
}

export const useCropEdit = create<CropEditState>((set) => ({
  active: false,
  setActive: (active) => {
    if (active) {
      useMaskEdit.getState().select(null);
      useRetouchEdit.getState().setActive(false);
    }
    set({ active });
  },
}));

useMaskEdit.subscribe((s, prev) => {
  if (s.maskId && s.maskId !== prev.maskId) useCropEdit.setState({ active: false });
});
useRetouchEdit.subscribe((s, prev) => {
  if (s.active && !prev.active) useCropEdit.setState({ active: false });
});
// Another photo, or leaving Develop, starts without the tool.
useDevelop.subscribe((s, prev) => {
  if (s.photo?.id !== prev.photo?.id) useCropEdit.setState({ active: false });
});
useView.subscribe((s, prev) => {
  if (s.module !== prev.module) useCropEdit.setState({ active: false });
});

/** Replaces the crop without a history step (while dragging). */
export function changeCrop(crop: DevelopSettings["crop"]): void {
  useDevelop.getState().change("crop", crop);
}

/** Records the crop as it is now as one history step. */
export function commitCrop(): Promise<void> {
  return useDevelop.getState().commit("Crop");
}
