import { describe, expect, it } from "vitest";
import type { AiPlaneLookup } from "@/modules/ai/segmentTypes";
import { decode, encode, type Vec3 } from "./color";
import { createEditDocument, migrateEditDocument } from "./editDocument";
import { BACKGROUND_MODE_IDS, backgroundTarget } from "./pipeline/background";
import { checkerCell, checkerGrey, encodedWorkingTo8 } from "./pipeline/convert";
import { renderCpu } from "./pipeline/cpuRenderer";
import type { FloatImage, Plane } from "./pipeline/image";
import { buildRenderParams, hexToWorking } from "./pipeline/params";
import { defaultSettings, mergeSettings, sanitizeSettingsPatch, type DeepPartial, type DevelopSettings } from "./settings";

const W = 200;
const H = 40;
/** Subject colour (left) and old background colour (right), linear working space. */
const SUBJECT: Vec3 = [0.6, 0.12, 0.08];
const OLD: Vec3 = [0.05, 0.25, 0.7];

/** Subject coverage across x: 1 left of x = 97, 0 right of x = 103 (3 % of the width), a smooth ramp in between. */
function coverageAt(x: number): number {
  const t = Math.min(1, Math.max(0, (103 - (x + 0.5)) / 6));
  return t * t * (3 - 2 * t);
}

const plane: Plane = { width: W, height: H, data: new Float32Array(W * H) };
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) plane.data[y * W + x] = coverageAt(x);

/** The photo: on the soft edge each pixel mixes the subject with the old background. */
const photo: FloatImage = { width: W, height: H, data: new Float32Array(W * H * 4) };
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const a = coverageAt(x);
    photo.data.set([...SUBJECT.map((s, c) => a * s + (1 - a) * OLD[c]), 1], (y * W + x) * 4);
  }
}

const ai: AiPlaneLookup = (target) => (target === "subject" ? { plane, version: "test" } : null);
const ctx = { isRaw: false, srcWidth: W, srcHeight: H, fullWidth: W, fullHeight: H };

function render(background: DeepPartial<DevelopSettings["background"]>, lookup: AiPlaneLookup | undefined = ai) {
  const params = buildRenderParams(mergeSettings(defaultSettings(), { background }), { ...ctx, ai: lookup });
  return { params, out: renderCpu({ source: photo, params }) };
}

/** Linear colour and alpha of an output pixel (row 20). */
function at(img: FloatImage, x: number): { rgb: Vec3; alpha: number } {
  const i = (20 * img.width + x) * 4;
  return { rgb: [decode(img.data[i]), decode(img.data[i + 1]), decode(img.data[i + 2])], alpha: img.data[i + 3] };
}

const distance = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const mixed = (a: number, fg: Vec3, bg: Vec3): Vec3 => [0, 1, 2].map((c) => a * fg[c] + (1 - a) * bg[c]) as Vec3;

describe("background replacement", () => {
  it("is off by default and needs no AI selection", () => {
    const { params } = render({}, undefined);
    expect(params.bgMode).toBe(0);
    expect(params.aiPending).toEqual([]);
    expect(backgroundTarget(defaultSettings())).toBeNull();
  });

  it("waits for its AI selection: the frame is incomplete and nothing is replaced yet", () => {
    const { params, out } = render({ mode: "color", subject: "person" });
    expect(params.aiPending).toEqual(["person"]);
    expect(params.bgMode).toBe(0);
    expect(distance(at(out, 190).rgb, OLD)).toBeLessThan(0.01);
  });

  it("a new colour replaces the old background, also inside soft edges (no fringe of the old one)", () => {
    const white: Vec3 = [1, 1, 1];
    const { params, out } = render({ mode: "color", color: "#ffffff" });
    expect(params.bgMode).toBe(BACKGROUND_MODE_IDS.color);
    expect(distance(at(out, 5).rgb, SUBJECT)).toBeLessThan(0.01);
    expect(distance(at(out, 190).rgb, white)).toBeLessThan(0.01);
    // On the edge the result should be the subject over white. Blending the new colour over the
    // photo instead would keep (1 − a) × a of the old blue there.
    let worst = 0;
    let worstNaive = 0;
    for (let x = 95; x < 106; x++) {
      const a = coverageAt(x);
      const expected = mixed(a, SUBJECT, white);
      worst = Math.max(worst, distance(at(out, x).rgb, expected));
      worstNaive = Math.max(worstNaive, distance(mixed(a, at(photo, x).rgb, white), expected));
    }
    expect(worst).toBeLessThan(0.25 * worstNaive);
  });

  it("the colour is sRGB", () => {
    const { out } = render({ mode: "color", color: "#336699" });
    expect(distance(at(out, 190).rgb, hexToWorking("#336699"))).toBeLessThan(0.01);
    expect(hexToWorking("not a colour")).toEqual([0, 0, 0]);
  });

  it("remove makes the background transparent and keeps the subject's own colour on the edge", () => {
    const { out } = render({ mode: "remove" });
    expect(at(out, 5).alpha).toBe(1);
    expect(at(out, 190).alpha).toBeLessThan(0.001);
    // Nothing of the old background stays in the transparent part (it would show without alpha).
    expect(at(out, 190).rgb).toEqual([0, 0, 0]);
    for (const x of [98, 99, 100]) {
      const { rgb, alpha } = at(out, x);
      expect(alpha).toBeCloseTo(coverageAt(x), 3);
      // The photo's own colour there is far from the subject's (mixed with blue).
      expect(distance(rgb, SUBJECT)).toBeLessThan(0.25 * distance(at(photo, x).rgb, SUBJECT));
    }
  });

  it("blur blurs the background without spreading the subject into it", () => {
    // A striped old background; the blur averages the stripes.
    const striped: FloatImage = { width: W, height: H, data: photo.data.slice() };
    for (let y = 0; y < H; y++) {
      for (let x = 104; x < W; x++) striped.data.set(x % 4 < 2 ? [0.02, 0.1, 0.4, 1] : [0.08, 0.4, 1, 1], (y * W + x) * 4);
    }
    const params = buildRenderParams(mergeSettings(defaultSettings(), { background: { mode: "blur", blur: 60 } }), { ...ctx, ai });
    const out = renderCpu({ source: striped, params });
    const stripes = Math.abs(at(out, 160).rgb[2] - at(out, 162).rgb[2]);
    expect(stripes).toBeLessThan(0.05); // was 0.6
    // Right next to the edge the blurred background is still blue, not reddened by the subject.
    expect(at(out, 105).rgb[0]).toBeLessThan(0.1);
    expect(distance(at(out, 5).rgb, SUBJECT)).toBeLessThan(0.01);
  });

  it("transparent parts are displayed over a checkerboard", () => {
    const { out } = render({ mode: "remove" });
    const bytes = encodedWorkingTo8(out, "srgb");
    const cell = checkerCell(W, H);
    const shown = (x: number, y: number) => bytes[(y * W + x) * 4 + 1];
    expect(shown(190, 0)).toBe(Math.round(encode(checkerGrey(190, 0, cell)) * 255));
    expect(shown(190, 0)).not.toBe(shown(190, cell)); // neighbouring squares differ
    expect(bytes[(20 * W + 190) * 4 + 3]).toBe(255);
  });
});

describe("background settings", () => {
  it("unknown modes, subjects and colours are dropped", () => {
    const patch = sanitizeSettingsPatch({ background: { mode: "explode", subject: "car", color: "red", blur: 30 } });
    expect(patch.background).toEqual({ blur: 30 });
    expect(sanitizeSettingsPatch({ background: { mode: "remove", subject: "person", color: "#A0b1C2" } }).background).toEqual({
      mode: "remove",
      subject: "person",
      color: "#A0b1C2",
    });
  });

  it("documents saved before background replacement existed get the default (keep)", () => {
    const old = createEditDocument("p1", false) as unknown as { settings: Record<string, unknown> };
    delete old.settings.background;
    expect(migrateEditDocument(old).settings.background).toEqual(defaultSettings().background);
    const broken = createEditDocument("p2", false) as unknown as { settings: { background: unknown } };
    broken.settings.background = { mode: "nonsense", color: 5, blur: 20 };
    expect(migrateEditDocument(broken).settings.background).toEqual({ ...defaultSettings().background, blur: 20 });
  });
});
