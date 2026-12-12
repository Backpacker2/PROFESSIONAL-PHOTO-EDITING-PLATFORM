import { describe, expect, it } from "vitest";
import type { FloatImage } from "@/modules/develop/pipeline/image";
import { apply, fitHomography, focalFromHomography, ransacHomography, type Mat3 } from "./homography";
import { largestRectangle, stitchPanorama } from "./stitch";

const W = 360;
const H = 240;
const F = 300; // true focal length of the synthetic camera, in pixels

function hash(a: number, b: number, seed = 0): number {
  const h = Math.sin(a * 12.9898 + b * 78.233 + seed * 37.719) * 43758.5453;
  return h - Math.floor(h);
}

/** The scene around the camera: random blocks of 0.02 rad, with brightness 0.05 … 0.65. */
function world(theta: number, phi: number, seed = 0): number {
  return 0.05 + 0.6 * hash(Math.floor(theta / 0.02), Math.floor(phi / 0.02), seed);
}

/** A frame of the scene with the camera turned `yaw` degrees, brightness scaled by `gain`. */
function frame(yawDeg: number, gain = 1, seed = 0): FloatImage {
  const yaw = (yawDeg * Math.PI) / 180;
  const data = new Float32Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const X = x + 0.5 - W / 2;
      const Y = y + 0.5 - H / 2;
      const wx = X * Math.cos(yaw) + F * Math.sin(yaw);
      const wz = -X * Math.sin(yaw) + F * Math.cos(yaw);
      const v = world(Math.atan2(wx, wz), Math.atan2(Y, Math.hypot(wx, wz)), seed) * gain;
      data.set([v, v, v, 1], (y * W + x) * 4);
    }
  }
  return { width: W, height: H, data };
}

/**
 * Median and 80th percentile of |panorama − scene| over covered pixels. A panorama pixel is a
 * ray: angle u/focal around the stitcher's cylinder and height v. It is turned back into a point
 * of the reference frame's plane and looked up in the scene with the camera's true focal length.
 */
function cylindricalError(result: ReturnType<typeof stitchPanorama>, focal: number): { median: number; p80: number } {
  const errors: number[] = [];
  const { image, origin, scale } = result;
  for (let j = 2; j < image.height - 2; j += 3) {
    for (let i = 2; i < image.width - 2; i += 3) {
      const v = image.data[(j * image.width + i) * 4];
      if (v === 0) continue;
      const theta = (origin.x + (i + 0.5) / scale) / focal;
      const x = focal * Math.tan(theta);
      const y = (origin.y + (j + 0.5) / scale) / Math.cos(theta);
      errors.push(Math.abs(v - world(Math.atan2(x, F), Math.atan2(y, Math.hypot(x, F)))));
    }
  }
  errors.sort((a, b) => a - b);
  return { median: errors[errors.length >> 1], p80: errors[Math.floor(errors.length * 0.8)] };
}

/**
 * Median and 80th percentile of |panorama − scene| over covered pixels, by angle: a panorama
 * pixel (u, v) is the ray at angle u/focal around the cylinder and elevation atan(v/focal), here
 * relative to the reference frame, which was shot at `referenceYaw` degrees. Valid all the way
 * round (unlike cylindricalError, which goes through the reference plane).
 */
function angularError(result: ReturnType<typeof stitchPanorama>, referenceYaw: number): { median: number; p80: number } {
  const errors: number[] = [];
  const { image, origin, scale, focal } = result;
  for (let j = 2; j < image.height - 2; j += 3) {
    for (let i = 2; i < image.width - 2; i += 3) {
      const v = image.data[(j * image.width + i) * 4];
      if (v === 0) continue;
      const theta = (origin.x + (i + 0.5) / scale) / focal! + (referenceYaw * Math.PI) / 180;
      const phi = Math.atan((origin.y + (j + 0.5) / scale) / focal!);
      errors.push(Math.abs(v - world(Math.atan2(Math.sin(theta), Math.cos(theta)), phi)));
    }
  }
  errors.sort((a, b) => a - b);
  return { median: errors[errors.length >> 1], p80: errors[Math.floor(errors.length * 0.8)] };
}

describe("homographies", () => {
  const truth: Mat3 = Float64Array.of(1.1, 0.05, 12, -0.03, 0.95, -7, 0.0004, -0.0002, 1);
  const points = Float64Array.from({ length: 80 }, (_, k) => (hash(k, 1) - 0.5) * 400);
  const mapped = new Float64Array(80);
  for (let k = 0; k < 40; k++) [mapped[k * 2], mapped[k * 2 + 1]] = apply(truth, points[k * 2], points[k * 2 + 1]);
  const all = Array.from({ length: 40 }, (_, k) => k);

  it("are fitted exactly from exact correspondences", () => {
    const h = fitHomography(points, all, mapped, all)!;
    for (let k = 0; k < 9; k++) expect(h[k]).toBeCloseTo(truth[k], 6);
  });

  it("are found by RANSAC despite a third of the matches being wrong", () => {
    const noisy = Float64Array.from(mapped);
    for (let k = 0; k < 13; k++) noisy[k * 3 * 2] += 50 + 30 * hash(k, 2);
    const matches = Int32Array.from(all.flatMap((k) => [k, k]));
    const fit = ransacHomography(points, noisy, matches, 1)!;
    expect(fit.inliers.length).toBe(40 - 13);
    for (let k = 0; k < 9; k++) expect(fit.h[k]).toBeCloseTo(truth[k], 5);
  });

  it("give the focal length of a rotating camera", () => {
    const yaw = 0.35;
    // H = K·R·K⁻¹ with K = diag(F, F, 1) (centred coordinates), R a turn about the vertical axis.
    const h: Mat3 = Float64Array.of(Math.cos(yaw), 0, F * Math.sin(yaw), 0, 1, 0, -Math.sin(yaw) / F, 0, Math.cos(yaw));
    for (let k = 0; k < 9; k++) h[k] /= Math.cos(yaw);
    // A pure turn about one axis only determines f from one formula; add a slight tilt.
    const tilt = 0.08;
    const rx: Mat3 = Float64Array.of(1, 0, 0, 0, Math.cos(tilt), -F * Math.sin(tilt), 0, Math.sin(tilt) / F, Math.cos(tilt));
    const combined = Float64Array.from({ length: 9 }, (_, i) => {
      const r = Math.floor(i / 3);
      const c = i % 3;
      return h[r * 3] * rx[c] + h[r * 3 + 1] * rx[3 + c] + h[r * 3 + 2] * rx[6 + c];
    });
    for (let k = 0; k < 9; k++) combined[k] /= combined[8];
    expect(Math.abs(focalFromHomography(combined)! / F - 1)).toBeLessThan(0.01);
  });
});

describe("panorama stitching", () => {
  it("finds the largest fully covered rectangle", () => {
    const mask = Uint8Array.from([0, 1, 1, 1, 0, 1, 1, 1, 1, 0, 0, 1, 1, 1, 1, 0, 0, 0, 1, 0]);
    expect(largestRectangle(mask, 5, 4)).toEqual({ x0: 1, y0: 0, x1: 4, y1: 3 });
  });

  it("stitches a turning camera on a cylinder: focal length, layout, exposure and pixels match the scene", () => {
    // Frames in shuffled order, the outer ones exposed differently.
    const result = stitchPanorama([frame(35, 1.25), frame(-35, 0.8), frame(0)], { projection: "cylindrical", autoCrop: false });
    expect(result.used).toEqual([0, 1, 2]);
    expect(result.reference).toBe(2);
    expect(Math.abs(result.focal! / F - 1)).toBeLessThan(0.05);
    expect(result.gains[0]).toBeCloseTo(0.8, 1);
    expect(result.gains[1]).toBeCloseTo(1.25, 1);
    // 70° of turning plus one frame's field of view, around a cylinder of radius F.
    const span = F * ((70 * Math.PI) / 180 + 2 * Math.atan(W / 2 / F));
    expect(Math.abs(result.image.width / span - 1)).toBeLessThan(0.06);
    const error = cylindricalError(result, result.focal!);
    expect(error.median).toBeLessThan(0.002);
    expect(error.p80).toBeLessThan(0.01);
  });

  it("stitches frames turned beyond 90° from the reference (up to ±120°) without losing or flipping them", () => {
    const yaws = [-120, -90, -60, -30, 0, 30, 60, 90, 120];
    const result = stitchPanorama(
      yaws.map((yaw) => frame(yaw)),
      { projection: "cylindrical", autoCrop: false },
    );
    expect(result.used).toEqual(yaws.map((_, i) => i));
    const referenceYaw = yaws[result.reference];
    expect(Math.abs(referenceYaw)).toBeLessThanOrEqual(30);
    const span = result.focal! * ((240 * Math.PI) / 180 + 2 * Math.atan(W / 2 / F));
    expect(Math.abs(result.image.width / span - 1)).toBeLessThan(0.03);
    const error = angularError(result, referenceYaw);
    expect(error.median).toBeLessThan(0.002);
    expect(error.p80).toBeLessThan(0.02);
  }, 30_000);

  it("refuses a set that covers more than a full circle", () => {
    const yaws = Array.from({ length: 12 }, (_, i) => -165 + i * 30);
    expect(() => stitchPanorama(yaws.map((yaw) => frame(yaw)), { projection: "cylindrical", autoCrop: false })).toThrow(/full circle/);
  }, 30_000);

  it("auto crop leaves only covered pixels", () => {
    const result = stitchPanorama([frame(-30), frame(0), frame(30)], { projection: "cylindrical", autoCrop: true });
    let empty = 0;
    for (let i = 0; i < result.image.data.length; i += 4) if (result.image.data[i] < 0.01) empty++;
    expect(empty).toBe(0);
    expect(result.image.width).toBeGreaterThan(W * 1.5);
  });

  it("perspective keeps the reference frame undistorted and refuses views that are too wide", () => {
    const result = stitchPanorama([frame(0), frame(25)], { projection: "perspective", autoCrop: false });
    // The reference frame's centre is at panorama (0, 0): its pixels appear unchanged there.
    const { image, origin, scale } = result;
    const ref = frame(0);
    const reference = result.reference === 0 ? ref : frame(25);
    let worst = 0;
    for (const [x, y] of [
      [100, 80],
      [180, 120],
      [250, 170],
    ]) {
      const i = Math.round((x - W / 2 - origin.x) * scale - 0.5);
      const j = Math.round((y - H / 2 - origin.y) * scale - 0.5);
      const want = reference.data[(y * W + x) * 4];
      const near = [image.data[(j * image.width + i) * 4], image.data[(j * image.width + i + 1) * 4], image.data[((j + 1) * image.width + i) * 4]];
      worst = Math.max(worst, Math.min(...near.map((v) => Math.abs(v - want))));
    }
    expect(worst).toBeLessThan(0.03);
    expect(() => stitchPanorama([frame(-70), frame(-35), frame(0), frame(35), frame(70)], { projection: "perspective", autoCrop: false })).toThrow(
      /too wide/,
    );
  });

  it("leaves out a photo that does not overlap, and refuses when nothing overlaps", () => {
    const result = stitchPanorama([frame(-30), frame(0), frame(0, 1, 7)], { projection: "cylindrical", autoCrop: false });
    expect(result.used).toEqual([0, 1]);
    expect(Number.isNaN(result.gains[2])).toBe(true);
    expect(() => stitchPanorama([frame(0), frame(0, 1, 7)], { projection: "cylindrical", autoCrop: false })).toThrow(/overlap/);
  });
});
