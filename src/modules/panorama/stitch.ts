import { decode } from "@/modules/develop/color";
import type { FloatImage } from "@/modules/develop/pipeline/image";
import { boxBlur, detectFeatures, grayFrom, matchFeatures, type Features, type GrayImage } from "./features";
import { determinant, focalFromHomography, invert, multiply, ransacHomography, type Mat3 } from "./homography";

/**
 * Panorama stitching of overlapping frames from a camera turning about its position.
 *
 * 1. Features are found and matched between every pair of frames (features.ts); pairs with a
 *    consistent homography (RANSAC) are linked.
 * 2. The links form a tree (most matches first); the frame in its middle is the reference and
 *    every frame gets a transform onto the reference frame's plane.
 * 3. Projection: "perspective" keeps straight lines straight (narrow panoramas); "cylindrical"
 *    wraps the view around a cylinder with the focal length estimated from the homographies, so
 *    wide panoramas stay usable.
 * 4. Exposure differences are compensated from the matched points, and frames are blended with
 *    weights that fall off towards their edges (in linear light, so seams do not shift tones).
 * 5. Optional auto crop to the largest rectangle that every pixel of is covered.
 */

export type Projection = "perspective" | "cylindrical";

export interface PanoramaOptions {
  projection: Projection;
  autoCrop: boolean;
  /** Output size limit; larger panoramas are rendered at a reduced scale. */
  maxOutputPixels?: number;
}

export interface PanoramaResult {
  image: FloatImage;
  /** Indices of the frames in the panorama (frames that matched nothing are left out). */
  used: number[];
  reference: number;
  /** Estimated focal length of the frames, in input pixels (null when it could not be estimated). */
  focal: number | null;
  /** Per input: brightness factor applied to match the reference (NaN when left out). */
  gains: number[];
  /** Output pixels per input pixel at the centre of the reference frame. */
  scale: number;
  /**
   * Panorama coordinates of the output's top-left corner: output pixel (i, j) covers panorama
   * point (origin.x + (i + 0.5) / scale, origin.y + (j + 0.5) / scale). In those coordinates the
   * reference frame's centre is (0, 0); cylindrical x is focal × angle.
   */
  origin: { x: number; y: number };
}

export const MIN_PANORAMA_PHOTOS = 2;
export const MAX_PANORAMA_PHOTOS = 12;
/** Long side of the images features are found on. */
const FEATURE_SIZE = 1000;
const DEFAULT_MAX_OUTPUT_PIXELS = 20_000_000;
/** A link needs this many matches that agree on one homography. */
const MIN_INLIERS = 20;

interface Frame {
  image: FloatImage;
  features: Features;
  /** Feature points in input pixels, relative to the image centre. */
  centred: Float64Array;
  smooth: GrayImage;
  /** Feature image pixels per input pixel. */
  scale: number;
}

interface Link {
  a: number;
  b: number;
  /** Maps frame a's centred coordinates to frame b's. */
  h: Mat3;
  inliers: number;
  /** Brightness of b relative to a, from the matched points. */
  ratio: number;
}

function prepare(image: FloatImage): Frame {
  const { gray, scale } = grayFrom(image, FEATURE_SIZE);
  const features = detectFeatures(gray);
  const centred = new Float64Array(features.count * 2);
  for (let k = 0; k < features.count; k++) {
    centred[k * 2] = (features.points[k * 2] + 0.5) / scale - image.width / 2;
    centred[k * 2 + 1] = (features.points[k * 2 + 1] + 0.5) / scale - image.height / 2;
  }
  return { image, features, centred, smooth: boxBlur(gray, 2), scale };
}

function linkFrames(frames: Frame[], a: number, b: number): Link | null {
  const fa = frames[a];
  const fb = frames[b];
  const matches = matchFeatures(fa.features, fb.features);
  const fit = ransacHomography(fa.centred, fb.centred, matches, 3 / Math.min(fa.scale, fb.scale));
  if (!fit || fit.inliers.length < MIN_INLIERS) return null;
  // Brightness ratio at the matched points (median of linear ratios).
  const ratios: number[] = [];
  for (const k of fit.inliers) {
    const ia = matches[k * 2];
    const ib = matches[k * 2 + 1];
    const va = decode(fa.smooth.data[Math.round(fa.features.points[ia * 2 + 1]) * fa.smooth.width + Math.round(fa.features.points[ia * 2])]);
    const vb = decode(fb.smooth.data[Math.round(fb.features.points[ib * 2 + 1]) * fb.smooth.width + Math.round(fb.features.points[ib * 2])]);
    if (va > 0.01 && vb > 0.01 && va < 0.9 && vb < 0.9) ratios.push(vb / va);
  }
  ratios.sort((p, q) => p - q);
  const ratio = ratios.length >= 5 ? ratios[ratios.length >> 1] : 1;
  return { a, b, h: fit.h, inliers: fit.inliers.length, ratio };
}

/** Maximum spanning tree (Prim) over the links, from the frame with the strongest links. */
function spanningTree(count: number, links: Link[]): { parent: Int32Array; linkTo: Array<Link | null>; members: number[] } {
  const strength = new Float64Array(count);
  for (const l of links) {
    strength[l.a] += l.inliers;
    strength[l.b] += l.inliers;
  }
  const start = strength.indexOf(Math.max(...strength));
  const parent = new Int32Array(count).fill(-1);
  const linkTo: Array<Link | null> = new Array(count).fill(null);
  const inTree = new Set([start]);
  for (;;) {
    let best: Link | null = null;
    for (const l of links) {
      if (inTree.has(l.a) === inTree.has(l.b)) continue;
      if (!best || l.inliers > best.inliers) best = l;
    }
    if (!best) break;
    const child = inTree.has(best.a) ? best.b : best.a;
    parent[child] = child === best.a ? best.b : best.a;
    linkTo[child] = best;
    inTree.add(child);
  }
  return { parent, linkTo, members: [...inTree] };
}

/** The member whose farthest tree neighbour is nearest (the middle of the panorama). */
function treeCentre(members: number[], parent: Int32Array): number {
  const neighbours = new Map<number, number[]>(members.map((m) => [m, []]));
  for (const m of members) {
    if (parent[m] >= 0) {
      neighbours.get(m)!.push(parent[m]);
      neighbours.get(parent[m])!.push(m);
    }
  }
  let best = members[0];
  let bestDepth = Infinity;
  for (const m of members) {
    const depth = new Map([[m, 0]]);
    const queue = [m];
    for (let q = 0; q < queue.length; q++) {
      for (const n of neighbours.get(queue[q])!) {
        if (!depth.has(n)) {
          depth.set(n, depth.get(queue[q])! + 1);
          queue.push(n);
        }
      }
    }
    const far = Math.max(...depth.values());
    if (far < bestDepth) {
      bestDepth = far;
      best = m;
    }
  }
  return best;
}

/** Re-roots the tree at `root`: transforms (frame → reference plane) and gains per member. */
function transformsFrom(root: number, members: number[], links: Array<Link | null>, parent: Int32Array) {
  const adjacency = new Map<number, Array<{ to: number; link: Link }>>(members.map((m) => [m, []]));
  for (const m of members) {
    const l = links[m];
    if (!l || parent[m] < 0) continue;
    adjacency.get(l.a)!.push({ to: l.b, link: l });
    adjacency.get(l.b)!.push({ to: l.a, link: l });
  }
  const transform = new Map<number, Mat3>([[root, Float64Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1)]]);
  const gain = new Map<number, number>([[root, 1]]);
  const queue = [root];
  for (let q = 0; q < queue.length; q++) {
    const from = queue[q];
    for (const { to, link } of adjacency.get(from)!) {
      if (transform.has(to)) continue;
      // Homography from `to` into `from`, then on to the reference.
      const toFrom = link.a === to ? link.h : invert(link.h);
      const scaled = multiply(transform.get(from)!, toFrom);
      // Scale to determinant 1, like the rotation K·R·K⁻¹ it stands for. (Dividing by [8], the
      // cosine of the angle to the reference, would blow up at 90° and flip the ray beyond it.)
      const norm = Math.cbrt(determinant(scaled));
      for (let k = 0; k < 9; k++) scaled[k] /= norm;
      transform.set(to, scaled);
      // `ratio` is brightness of b relative to a; gains scale a frame to the reference.
      const toRelativeToFrom = link.a === from ? link.ratio : 1 / link.ratio;
      gain.set(to, gain.get(from)! / toRelativeToFrom);
      queue.push(to);
    }
  }
  return { transform, gain };
}

/** Bilinear sample of a linear image at continuous pixel coordinates (pixel centres at i + 0.5). */
function sample(image: FloatImage, px: number, py: number, out: Float64Array): void {
  const x = Math.min(image.width - 1, Math.max(0, px - 0.5));
  const y = Math.min(image.height - 1, Math.max(0, py - 0.5));
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(image.width - 1, x0 + 1);
  const y1 = Math.min(image.height - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;
  const d = image.data;
  const w = image.width;
  for (let c = 0; c < 3; c++) {
    const top = d[(y0 * w + x0) * 4 + c] * (1 - fx) + d[(y0 * w + x1) * 4 + c] * fx;
    const bottom = d[(y1 * w + x0) * 4 + c] * (1 - fx) + d[(y1 * w + x1) * 4 + c] * fx;
    out[c] = top * (1 - fy) + bottom * fy;
  }
}

/** Largest axis-aligned rectangle of set cells in a mask (histogram method). */
export function largestRectangle(mask: Uint8Array, width: number, height: number): { x0: number; y0: number; x1: number; y1: number } | null {
  const heights = new Int32Array(width);
  let best: { x0: number; y0: number; x1: number; y1: number; area: number } | null = null;
  const stack: number[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) heights[x] = mask[y * width + x] ? heights[x] + 1 : 0;
    stack.length = 0;
    for (let x = 0; x <= width; x++) {
      const h = x < width ? heights[x] : 0;
      while (stack.length && heights[stack[stack.length - 1]] >= h) {
        const top = stack.pop()!;
        const left = stack.length ? stack[stack.length - 1] + 1 : 0;
        const area = heights[top] * (x - left);
        if (heights[top] > 0 && (!best || area > best.area)) best = { x0: left, x1: x, y0: y - heights[top] + 1, y1: y + 1, area };
      }
      stack.push(x);
    }
  }
  return best ? { x0: best.x0, y0: best.y0, x1: best.x1, y1: best.y1 } : null;
}

/** Stitches 2–12 overlapping frames into one linear panorama. */
export function stitchPanorama(images: readonly FloatImage[], options: PanoramaOptions): PanoramaResult {
  if (images.length < MIN_PANORAMA_PHOTOS || images.length > MAX_PANORAMA_PHOTOS) {
    throw new Error(`A panorama needs ${MIN_PANORAMA_PHOTOS} to ${MAX_PANORAMA_PHOTOS} photos.`);
  }
  const frames = images.map(prepare);
  const links: Link[] = [];
  for (let a = 0; a < frames.length; a++) {
    for (let b = a + 1; b < frames.length; b++) {
      const link = linkFrames(frames, a, b);
      if (link) links.push(link);
    }
  }
  if (links.length === 0) throw new Error("The photos do not overlap enough to be stitched. Shoot with about a third of each frame overlapping.");
  const tree = spanningTree(frames.length, links);
  const reference = treeCentre(tree.members, tree.parent);
  const { transform, gain } = transformsFrom(reference, tree.members, tree.linkTo, tree.parent);

  const focals = tree.members
    .map((m) => tree.linkTo[m])
    .filter((l): l is Link => l !== null)
    .map((l) => focalFromHomography(l.h))
    .filter((f): f is number => f !== null && f > 0.2 * Math.max(images[0].width, images[0].height) && f < 20 * Math.max(images[0].width, images[0].height))
    .sort((p, q) => p - q);
  const focal = focals.length ? focals[focals.length >> 1] : null;
  const f = focal ?? Math.max(images[reference].width, images[reference].height);
  const cylindrical = options.projection === "cylindrical";

  /** Panorama coordinates (reference pixels at the centre) of a point of frame m (centred coordinates). */
  const toPanorama = (m: number, x: number, y: number): [number, number] => {
    const t = transform.get(m)!;
    const X = t[0] * x + t[1] * y + t[2];
    const Y = t[3] * x + t[4] * y + t[5];
    const Z = t[6] * x + t[7] * y + t[8];
    if (!cylindrical) return Z > 1e-9 ? [X / Z, Y / Z] : [NaN, NaN];
    // Ray (X/f, Y/f, Z) in the reference camera; θ around the cylinder, height on it. θ is taken
    // within half a turn of the frame's centre, so a frame across the back (±180°) stays in one piece.
    const centre = Math.atan2(t[2] / f, t[8]);
    let theta = Math.atan2(X / f, Z);
    theta = centre + (((((theta - centre + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI);
    return [f * theta, (f * (Y / f)) / Math.hypot(X / f, Z)];
  };

  // Bounds of the panorama from the frames' outlines.
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const m of tree.members) {
    const { width, height } = images[m];
    for (let k = 0; k <= 32; k++) {
      const t = k / 32;
      for (const [x, y] of [
        [t * width, 0],
        [t * width, height],
        [0, t * height],
        [width, t * height],
      ]) {
        const [u, v] = toPanorama(m, x - width / 2, y - height / 2);
        if (!Number.isFinite(u) || !Number.isFinite(v)) throw new Error("The view is too wide for a perspective panorama. Use the cylindrical projection.");
        minX = Math.min(minX, u);
        maxX = Math.max(maxX, u);
        minY = Math.min(minY, v);
        maxY = Math.max(maxY, v);
      }
    }
  }
  if (cylindrical && maxX - minX > 2 * Math.PI * f) {
    throw new Error("The photos cover more than a full circle; 360° panoramas are not supported yet. Leave out the last frame.");
  }
  const area = (maxX - minX) * (maxY - minY);
  const reach = (maxX - minX) / images[reference].width + (maxY - minY) / images[reference].height;
  if (!cylindrical && reach > 16) throw new Error("The view is too wide for a perspective panorama. Use the cylindrical projection.");
  const scale = Math.min(1, Math.sqrt((options.maxOutputPixels ?? DEFAULT_MAX_OUTPUT_PIXELS) / area));
  const outWidth = Math.max(1, Math.ceil((maxX - minX) * scale));
  const outHeight = Math.max(1, Math.ceil((maxY - minY) * scale));

  // Accumulate each frame over its own part of the panorama.
  const acc = new Float32Array(outWidth * outHeight * 4);
  const rgb = new Float64Array(3);
  for (const m of tree.members) {
    const image = images[m];
    const g = gain.get(m)!;
    const inverse = invert(transform.get(m)!);
    // The frame's part of the panorama (from its outline).
    let fx0 = Infinity;
    let fy0 = Infinity;
    let fx1 = -Infinity;
    let fy1 = -Infinity;
    for (let k = 0; k <= 32; k++) {
      const t = k / 32;
      for (const [x, y] of [
        [t * image.width, 0],
        [t * image.width, image.height],
        [0, t * image.height],
        [image.width, t * image.height],
      ]) {
        const [u, v] = toPanorama(m, x - image.width / 2, y - image.height / 2);
        fx0 = Math.min(fx0, u);
        fx1 = Math.max(fx1, u);
        fy0 = Math.min(fy0, v);
        fy1 = Math.max(fy1, v);
      }
    }
    const ox0 = Math.max(0, Math.floor((fx0 - minX) * scale) - 1);
    const ox1 = Math.min(outWidth, Math.ceil((fx1 - minX) * scale) + 1);
    const oy0 = Math.max(0, Math.floor((fy0 - minY) * scale) - 1);
    const oy1 = Math.min(outHeight, Math.ceil((fy1 - minY) * scale) + 1);
    const halfW = image.width / 2;
    const halfH = image.height / 2;
    for (let oy = oy0; oy < oy1; oy++) {
      const v = (oy + 0.5) / scale + minY;
      for (let ox = ox0; ox < ox1; ox++) {
        const u = (ox + 0.5) / scale + minX;
        // Point on the reference plane (homogeneous) for this panorama pixel.
        let qx: number;
        let qy: number;
        let qz: number;
        if (cylindrical) {
          // The ray (sin θ, v/f, cos θ) at angle θ = u/f, in reference plane units (x = f·X/Z).
          const theta = u / f;
          qx = f * Math.sin(theta);
          qy = v;
          qz = Math.cos(theta);
        } else {
          qx = u;
          qy = v;
          qz = 1;
        }
        const w = inverse[6] * qx + inverse[7] * qy + inverse[8] * qz;
        if (w <= 1e-9) continue;
        const x = (inverse[0] * qx + inverse[1] * qy + inverse[2] * qz) / w + halfW;
        const y = (inverse[3] * qx + inverse[4] * qy + inverse[5] * qz) / w + halfH;
        if (x < 0 || y < 0 || x > image.width || y > image.height) continue;
        // Weight: 1 in the middle, falling to 0 at the frame's edges.
        const weight = Math.min(1, x / halfW, (image.width - x) / halfW) * Math.min(1, y / halfH, (image.height - y) / halfH) + 1e-6;
        sample(image, x, y, rgb);
        const o = (oy * outWidth + ox) * 4;
        acc[o] += weight * g * rgb[0];
        acc[o + 1] += weight * g * rgb[1];
        acc[o + 2] += weight * g * rgb[2];
        acc[o + 3] += weight;
      }
    }
  }
  for (let i = 0; i < acc.length; i += 4) {
    const w = acc[i + 3];
    if (w > 0) {
      acc[i] /= w;
      acc[i + 1] /= w;
      acc[i + 2] /= w;
    }
  }

  let image: FloatImage = { width: outWidth, height: outHeight, data: acc };
  const origin = { x: minX, y: minY };
  if (options.autoCrop) {
    const mask = new Uint8Array(outWidth * outHeight);
    for (let i = 0; i < mask.length; i++) mask[i] = acc[i * 4 + 3] > 0 ? 1 : 0;
    const rect = largestRectangle(mask, outWidth, outHeight);
    if (rect) {
      const w = rect.x1 - rect.x0;
      const h = rect.y1 - rect.y0;
      // Crop in place (rows only move towards the start), so no second full-size buffer is needed.
      for (let y = 0; y < h; y++) acc.copyWithin(y * w * 4, ((rect.y0 + y) * outWidth + rect.x0) * 4, ((rect.y0 + y) * outWidth + rect.x1) * 4);
      image = { width: w, height: h, data: acc.subarray(0, w * h * 4) };
      origin.x += rect.x0 / scale;
      origin.y += rect.y0 / scale;
    }
  }
  for (let i = 3; i < image.data.length; i += 4) image.data[i] = 1;

  const gains = images.map((_, i) => gain.get(i) ?? NaN);
  return { image, used: [...tree.members].sort((p, q) => p - q), reference, focal, gains, scale, origin };
}
