import type { CropAspect, DevelopSettings } from "./settings";

/** Width/height ratios of the fixed crop aspects. */
export const CROP_ASPECTS: ReadonlyArray<{ id: CropAspect; label: string; ratio?: number }> = [
  { id: "original", label: "Original" },
  { id: "free", label: "Free" },
  { id: "1:1", label: "1 : 1", ratio: 1 },
  { id: "3:2", label: "3 : 2", ratio: 3 / 2 },
  { id: "4:5", label: "4 : 5", ratio: 4 / 5 },
  { id: "16:9", label: "16 : 9", ratio: 16 / 9 },
  { id: "9:16", label: "9 : 16", ratio: 9 / 16 },
];

/**
 * The largest crop with the given aspect ratio (in pixels) that fits inside the current crop,
 * centred on it. Crop values are fractions of the image (0..1), so the image size is needed
 * to turn a pixel ratio into fractions.
 */
export function cropToAspect(
  crop: DevelopSettings["crop"],
  aspect: CropAspect,
  imageWidth: number,
  imageHeight: number,
): DevelopSettings["crop"] {
  const ratio = aspect === "original" ? imageWidth / imageHeight : CROP_ASPECTS.find((a) => a.id === aspect)?.ratio;
  if (!ratio) return { ...crop, aspect };
  const cx = (crop.left + crop.right) / 2;
  const cy = (crop.top + crop.bottom) / 2;
  const availW = (crop.right - crop.left) * imageWidth;
  const availH = (crop.bottom - crop.top) * imageHeight;
  let w = availW;
  let h = w / ratio;
  if (h > availH) {
    h = availH;
    w = h * ratio;
  }
  const fw = w / imageWidth / 2;
  const fh = h / imageHeight / 2;
  return { ...crop, aspect, left: cx - fw, right: cx + fw, top: cy - fh, bottom: cy + fh };
}
