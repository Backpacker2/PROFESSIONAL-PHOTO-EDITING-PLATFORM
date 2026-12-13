import type { DevelopSettings } from "./settings";

/**
 * The crop as a box in image pixels, for dragging it on the photo.
 *
 * The stored crop is a rectangle in fractions of the image (left/top/right/bottom) that the
 * straighten angle rotates around its centre (see cropGeometry in pipeline/params.ts). A box is
 * the same thing in pixels: centre, width and height, so that a drag can work in the box's own
 * rotated frame and the aspect ratio stays exact in pixels.
 */
export interface CropBox {
  cx: number;
  cy: number;
  w: number;
  h: number;
}

/** A side or corner of the crop box, by compass direction ("n" is the top edge). */
export type CropHandle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
export const CROP_HANDLES: readonly CropHandle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

/** The smallest crop side, as a fraction of the image side. */
export const MIN_CROP_FRACTION = 0.02;

type Crop = DevelopSettings["crop"];

export function cropToBox(crop: Crop, width: number, height: number): CropBox {
  return {
    cx: ((crop.left + crop.right) / 2) * width,
    cy: ((crop.top + crop.bottom) / 2) * height,
    w: (crop.right - crop.left) * width,
    h: (crop.bottom - crop.top) * height,
  };
}

/** The crop for a box; the angle and aspect setting are kept from `crop`. */
export function boxToCrop(box: CropBox, crop: Crop, width: number, height: number): Crop {
  return {
    ...crop,
    left: (box.cx - box.w / 2) / width,
    right: (box.cx + box.w / 2) / width,
    top: (box.cy - box.h / 2) / height,
    bottom: (box.cy + box.h / 2) / height,
  };
}

/** The four corners of a box rotated by `angle` (radians) around its centre: nw, ne, se, sw. */
export function boxCorners(box: CropBox, angle: number): [number, number][] {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([sx, sy]) => {
    const x = (sx * box.w) / 2;
    const y = (sy * box.h) / 2;
    return [box.cx + cos * x - sin * y, box.cy + sin * x + cos * y];
  });
}

/**
 * The box after dragging `handle` to image point (px, py). The drag works in the box's rotated
 * frame: the opposite side or corner stays where it is. With `ratio` (width / height in pixels)
 * the box keeps that shape; a side handle then grows the other dimension around the centre.
 */
export function resizeBox(start: CropBox, handle: CropHandle, px: number, py: number, angle: number, ratio: number | null, minSide: number): CropBox {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  // The pointer in the start box's frame (origin at its centre, axes along its sides).
  const dx = px - start.cx;
  const dy = py - start.cy;
  const lx = cos * dx + sin * dy;
  const ly = -sin * dx + cos * dy;

  let left = -start.w / 2;
  let right = start.w / 2;
  let top = -start.h / 2;
  let bottom = start.h / 2;
  const east = handle.includes("e");
  const west = handle.includes("w");
  const north = handle.includes("n");
  const south = handle.includes("s");
  if (east) right = Math.max(lx, left + minSide);
  if (west) left = Math.min(lx, right - minSide);
  if (north) top = Math.min(ly, bottom - minSide);
  if (south) bottom = Math.max(ly, top + minSide);

  if (ratio) {
    let w = right - left;
    let h = bottom - top;
    const horizontal = east || west;
    const vertical = north || south;
    if (horizontal && vertical) {
      // A corner follows whichever side the pointer moved further.
      if (w / ratio >= h) h = w / ratio;
      else w = h * ratio;
    } else if (horizontal) h = w / ratio;
    else w = h * ratio;
    const grow = Math.max(1, minSide / w, minSide / h);
    w *= grow;
    h *= grow;
    if (horizontal) {
      if (east) right = left + w;
      else left = right - w;
    } else {
      left = -w / 2;
      right = w / 2;
    }
    if (vertical) {
      if (south) bottom = top + h;
      else top = bottom - h;
    } else {
      top = -h / 2;
      bottom = h / 2;
    }
  }

  const mx = (left + right) / 2;
  const my = (top + bottom) / 2;
  return { cx: start.cx + cos * mx - sin * my, cy: start.cy + sin * mx + cos * my, w: right - left, h: bottom - top };
}

/**
 * How far the rotated box reaches outside the image, in pixels (0 when it is inside). The crop
 * shows empty corners where it does: that is what dragging must not make worse.
 */
export function overshoot(box: CropBox, angle: number, width: number, height: number): number {
  let worst = 0;
  for (const [x, y] of boxCorners(box, angle)) worst = Math.max(worst, -x, x - width, -y, y - height);
  return worst;
}

/**
 * The furthest box on the way from `start` to `target` that stays inside the image (its rotated
 * corners). Width and height change in proportion along the way, so a locked aspect ratio stays
 * exact. A start box that already reaches outside (a straightened full frame, an older edit) may
 * move and shrink, but not reach further out.
 */
export function limitToImage(start: CropBox, target: CropBox, angle: number, width: number, height: number): CropBox {
  const allowed = overshoot(start, angle, width, height) + 1e-6 * Math.max(width, height);
  if (overshoot(target, angle, width, height) <= allowed) return target;
  const at = (t: number): CropBox => ({
    cx: start.cx + (target.cx - start.cx) * t,
    cy: start.cy + (target.cy - start.cy) * t,
    w: start.w + (target.w - start.w) * t,
    h: start.h + (target.h - start.h) * t,
  });
  // The overshoot is convex along the way, so the allowed part is one stretch starting at the start.
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (overshoot(at(mid), angle, width, height) <= allowed) lo = mid;
    else hi = mid;
  }
  return at(lo);
}

/** The box moved by (dx, dy) pixels as far as the image allows, sliding along an edge it meets. */
export function moveBox(start: CropBox, dx: number, dy: number, angle: number, width: number, height: number): CropBox {
  const across = limitToImage(start, { ...start, cx: start.cx + dx }, angle, width, height);
  return limitToImage(across, { ...across, cy: across.cy + dy }, angle, width, height);
}

/**
 * The box scaled about its centre to the largest size (at most its own) whose rotated corners
 * stay on the image. A box whose centre is off the image is returned as it is.
 */
export function fitRotated(box: CropBox, angle: number, width: number, height: number): CropBox {
  if (overshoot(box, angle, width, height) <= 0) return box;
  if (box.cx < 0 || box.cy < 0 || box.cx > width || box.cy > height) return box;
  const scaled = (k: number): CropBox => ({ ...box, w: box.w * k, h: box.h * k });
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (overshoot(scaled(mid), angle, width, height) <= 0) lo = mid;
    else hi = mid;
  }
  return scaled(lo);
}

/**
 * The crop for a new straighten angle, as Lightroom does it: the crop keeps its centre and shape
 * and shrinks as far as needed to show no empty corners. `base` is the crop the straightening
 * started from, so turning back towards the start grows it again.
 */
export function straightenCrop(base: Crop, degrees: number, width: number, height: number): Crop {
  const box = fitRotated(cropToBox(base, width, height), (degrees * Math.PI) / 180, width, height);
  return boxToCrop(box, { ...base, angle: degrees }, width, height);
}
