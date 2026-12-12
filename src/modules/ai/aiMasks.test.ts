import { describe, expect, it } from "vitest";
import { decode, luma } from "@/modules/develop/color";
import { aiTargetsUsed, newComponent, newMask, sanitizeMasks, type Mask, type MaskComponent } from "@/modules/develop/masks";
import { renderCpu } from "@/modules/develop/pipeline/cpuRenderer";
import { createImage, type FloatImage } from "@/modules/develop/pipeline/image";
import { buildRenderParams } from "@/modules/develop/pipeline/params";
import { defaultSettings } from "@/modules/develop/settings";
import { srgb8ToWorking } from "@/modules/develop/pipeline/convert";
import { AiMaskCache } from "./aiMasks";
import { segmentationInput } from "./input";
import type { RgbaImage } from "./refine";
import type { AiPlaneLookup, SegmentRequest, SegmentResponse } from "./segmentTypes";
import { targetsOf, type AiTarget } from "./targets";

const W = 40;
const H = 30;

function grey(): FloatImage {
  const img = createImage(W, H);
  for (let i = 0; i < W * H; i++) img.data.set([0.18, 0.18, 0.18, 1], i * 4);
  return img;
}

/** A plane that is 1 on the left half and 0 on the right half. */
function leftHalf(): Float32Array {
  const p = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W / 2; x++) p[y * W + x] = 1;
  return p;
}

function aiMask(target: AiTarget, patch: Partial<MaskComponent> = {}): Mask {
  const m = newMask("m", "AI", { ...newComponent("ai", "c"), target, ...patch } as MaskComponent);
  m.adjust.exposure = 1;
  return m;
}

function render(masks: Mask[], ai?: AiPlaneLookup) {
  const s = defaultSettings();
  s.masks = masks;
  const params = buildRenderParams(s, { isRaw: false, srcWidth: W, srcHeight: H, fullWidth: W, fullHeight: H, ai });
  return { params, image: renderCpu({ source: grey(), params }) };
}

const linearAt = (img: FloatImage, x: number, y: number) => {
  const i = (y * img.width + x) * 4;
  return decode(luma(img.data[i], img.data[i + 1], img.data[i + 2]));
};

const IMAGE: RgbaImage = { width: W, height: H, data: new Uint8ClampedArray(W * H * 4) };

/** A fake worker: every target of the requested source gets the left-half plane. */
function fakeCompute(log: SegmentRequest[], fail: Set<string> = new Set()) {
  return async (request: SegmentRequest): Promise<SegmentResponse> => {
    log.push(request);
    if (fail.has(request.source)) return { ok: false, error: `${request.source} failed` };
    const planes: Partial<Record<AiTarget, Float32Array>> = {};
    for (const t of targetsOf(request.source)) planes[t] = leftHalf();
    return { ok: true, planes };
  };
}

describe("AI mask components", () => {
  it("are left out until their plane exists, then select like a brush plane", () => {
    const base = render([]).image;
    const waiting = render([aiMask("subject")]);
    expect(waiting.params.aiPending).toEqual(["subject"]);
    expect(waiting.params.masks).toHaveLength(0);
    expect(Array.from(waiting.image.data)).toEqual(Array.from(base.data));

    const plane = { plane: { width: W, height: H, data: leftHalf() }, version: "v1" };
    const done = render([aiMask("subject")], (t) => (t === "subject" ? plane : null));
    expect(done.params.aiPending).toEqual([]);
    expect(linearAt(done.image, 5, 15) / linearAt(base, 5, 15)).toBeCloseTo(2, 1); // +1 EV on the left
    expect(linearAt(done.image, 35, 15)).toBeCloseTo(linearAt(base, 35, 15), 6); // right untouched

    // Another target of the same photo is still missing: only that mask waits.
    const mixed = render([aiMask("subject"), { ...aiMask("sky"), id: "m2" }], (t) => (t === "subject" ? plane : null));
    expect(mixed.params.aiPending).toEqual(["sky"]);
    expect(mixed.params.masks).toHaveLength(1);
  });

  it("are validated and only requested for masks that change something", () => {
    const [m] = sanitizeMasks([{ id: "m", components: [{ type: "ai", target: "<script>" }, { type: "ai", target: "hair" }], adjust: { exposure: 1 } }]);
    expect(m.components.map((c) => (c.type === "ai" ? c.target : c.type))).toEqual(["subject", "hair"]);
    expect([...aiTargetsUsed([m])]).toEqual(["subject", "hair"]);
    expect([...aiTargetsUsed([{ ...m, visible: false }, { ...m, adjust: { ...m.adjust, exposure: 0 } }])]).toEqual([]);
  });
});

describe("AI mask cache", () => {
  it("computes each source once per photo, also for requests that overlap", async () => {
    const log: SegmentRequest[] = [];
    const cache = new AiMaskCache(fakeCompute(log));
    let inputs = 0;
    const input = () => {
      inputs++;
      return IMAGE;
    };
    await Promise.all([cache.ensure("p", input, ["hair", "face"]), cache.ensure("p", input, ["skin", "subject"])]);
    expect(log.map((r) => r.source).sort()).toEqual(["objects", "people"]);
    expect(inputs).toBe(2); // once per ensure() that started work
    await cache.ensure("p", input, ["hair", "background"]);
    expect(log).toHaveLength(2);
    const hair = cache.lookup("p")("hair")!;
    const face = cache.lookup("p")("face")!;
    expect(hair.plane.data[0]).toBe(1);
    expect(hair.version).not.toBe(face.version);
    expect(cache.lookup("p")("sky")).toBeNull();
    expect(cache.lookup("other")("hair")).toBeNull();
    // Each request owns its pixels (they are transferred to the worker).
    expect(log[0].image.data).not.toBe(IMAGE.data);
  });

  it("remembers failures and retries them only when asked", async () => {
    const log: SegmentRequest[] = [];
    const cache = new AiMaskCache(fakeCompute(log, new Set(["people"])));
    await expect(cache.ensure("p", () => IMAGE, ["hair"])).rejects.toThrow("people failed");
    expect(cache.error("p", ["hair"])).toBe("people failed");
    expect(cache.error("p", ["sky"])).toBeNull();
    await expect(cache.ensure("p", () => IMAGE, ["hair"])).rejects.toThrow("people failed");
    expect(log).toHaveLength(1);
    await expect(cache.ensure("p", () => IMAGE, ["hair"], { retryFailed: true })).rejects.toThrow("people failed");
    expect(log).toHaveLength(2);
    // A wrongly sized reply is an error, not a plane.
    const bad = new AiMaskCache(async () => ({ ok: true, planes: { sky: new Float32Array(3) } }));
    await expect(bad.ensure("p", () => IMAGE, ["sky"])).rejects.toThrow("wrong size");
    expect(bad.lookup("p")("sky")).toBeNull();
  });

  it("keeps the planes of the last few photos", async () => {
    const cache = new AiMaskCache(fakeCompute([]), 2);
    for (const key of ["a", "b", "c"]) await cache.ensure(key, () => IMAGE, ["sky"]);
    expect(cache.lookup("a")("sky")).toBeNull();
    expect(cache.lookup("b")("sky")).not.toBeNull();
    expect(cache.lookup("c")("sky")).not.toBeNull();
  });

  it("keeps a photo whose computation is still running, so its result is not lost", async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let calls = 0;
    const fast = fakeCompute([]);
    const cache = new AiMaskCache(async (request) => {
      // The first request (photo "a") waits until released.
      if (++calls === 1) await gate;
      return fast(request);
    }, 1);
    const slow = cache.ensure("a", () => IMAGE, ["sky"]);
    await cache.ensure("b", () => IMAGE, ["sky"]);
    await cache.ensure("c", () => IMAGE, ["sky"]);
    release();
    await slow;
    expect(cache.lookup("a")("sky")).not.toBeNull();
    expect(cache.lookup("b")("sky")).toBeNull(); // evicted instead
    await cache.ensure("a", () => IMAGE, ["sky"]);
    expect(calls).toBe(3); // a once, b, c
  });

  it("never evicts the photo it was just asked for, also when older photos are still computing", async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const fast = fakeCompute([]);
    let calls = 0;
    let inputs = 0;
    const cache = new AiMaskCache(async (request) => {
      if (++calls <= 3) await gate; // photos a, b and c are still computing
      return fast(request);
    }, 3);
    const older = ["a", "b", "c"].map((key) => cache.ensure(key, () => IMAGE, ["sky"]));
    // Develop asks again on every render while "d" is not there yet.
    const renders = Array.from({ length: 5 }, () =>
      cache.ensure("d", () => {
        inputs++;
        return IMAGE;
      }, ["sky"]),
    );
    expect(inputs).toBe(1);
    release();
    await Promise.all([...older, ...renders]);
    expect(cache.lookup("d")("sky")).not.toBeNull();
    expect(calls).toBe(4); // a, b, c and d once each
  });

  it("stops waiting when the caller aborts; the computation still finishes and is kept", async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const fast = fakeCompute([]);
    const cache = new AiMaskCache(async (request) => {
      await gate;
      return fast(request);
    });
    const controller = new AbortController();
    const waiting = cache.ensure("p", () => IMAGE, ["sky"], { signal: controller.signal });
    controller.abort(new Error("cancelled"));
    await expect(waiting).rejects.toThrow("cancelled");
    release();
    await cache.ensure("p", () => IMAGE, ["sky"]);
    expect(cache.lookup("p")("sky")).not.toBeNull();
  });
});

describe("segmentation input", () => {
  it("gives the model the photo's own sRGB pixels", () => {
    const rgba = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < rgba.length; i++) rgba[i] = i % 4 === 3 ? 255 : (i * 37) % 256;
    const input = segmentationInput(srgb8ToWorking(rgba, W, H), false);
    expect(input.width).toBe(W);
    let worst = 0;
    for (let i = 0; i < rgba.length; i++) worst = Math.max(worst, Math.abs(input.data[i] - rgba[i]));
    expect(worst).toBeLessThanOrEqual(1);
  });

  it("brightens unrendered RAW data and stays within the mask size", () => {
    const big = createImage(3000, 2000);
    for (let i = 0; i < 3000 * 2000; i++) big.data.set([0.05, 0.05, 0.05, 1], i * 4);
    const input = segmentationInput(big, true);
    expect(Math.max(input.width, input.height)).toBeLessThanOrEqual(1024);
    expect(input.data[0]).toBeGreaterThan(230); // 0.05 scaled to 0.9 linear
    expect(segmentationInput(big, false).data[0]).toBeLessThan(80);
  });
});
