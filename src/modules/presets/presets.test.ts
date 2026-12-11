import { readFileSync } from "node:fs";
import path from "node:path";
import { zipSync, strToU8 } from "fflate";
import { describe, expect, it } from "vitest";
import { defaultSettings } from "@/modules/develop/settings";
import { applyPreset } from "./apply";
import { convertLightroomSettings, kelvinToIncremental } from "./convert";
import { parseDngPreset } from "./dng";
import { detectFormat, IMPORT_LIMITS, importPresetFiles, presetFromLightroom } from "./import";
import { parseLrTemplate, parseLuaTable } from "./lrtemplate";
import { parsePepPreset, serializePepPreset } from "./pepFormat";
import { parseXmpPreset } from "./xmp";

const FIXTURES = path.resolve(__dirname, "../../../tests/fixtures/presets");
const read = (name: string) => readFileSync(path.join(FIXTURES, name), "utf8");

/** Builds a minimal little-endian TIFF/DNG with an XMP packet in tag 700. */
function buildDngWithXmp(xmp: string): Uint8Array {
  const xmpBytes = new TextEncoder().encode(xmp);
  const entries = [
    { tag: 256, type: 4, count: 1, value: 1 },
    { tag: 257, type: 4, count: 1, value: 1 },
    { tag: 700, type: 1, count: xmpBytes.length, value: 0 },
  ];
  const ifdOffset = 8;
  const ifdSize = 2 + entries.length * 12 + 4;
  const dataOffset = ifdOffset + ifdSize;
  const buf = new Uint8Array(dataOffset + xmpBytes.length);
  const view = new DataView(buf.buffer);
  buf.set([0x49, 0x49, 0x2a, 0x00]);
  view.setUint32(4, ifdOffset, true);
  view.setUint16(ifdOffset, entries.length, true);
  entries.forEach((e, i) => {
    const p = ifdOffset + 2 + i * 12;
    view.setUint16(p, e.tag, true);
    view.setUint16(p + 2, e.type, true);
    view.setUint32(p + 4, e.count, true);
    view.setUint32(p + 8, e.tag === 700 ? dataOffset : e.value, true);
  });
  buf.set(xmpBytes, dataOffset);
  return buf;
}

describe("XMP preset reader", () => {
  it("reads the attribute form written by Lightroom Classic", () => {
    const preset = parseXmpPreset(read("lightroom-classic-warm-film.xmp"), "warm.xmp");
    expect(preset.name).toBe("Warm Film 01");
    expect(preset.group).toBe("Film Looks");
    expect(preset.uuid).toBe("6F1D4C9A2B3E4F5A8B7C6D5E4F3A2B1C");
    expect(preset.supportsAmount).toBe(true);
    expect(preset.settings.Exposure2012).toBe("+0.35");
    expect(preset.settings.ToneCurvePV2012).toEqual(["0, 18", "64, 60", "192, 200", "255, 245"]);
    // Nested Look resource is kept as a record, not flattened into the top level.
    const look = preset.settings.Look as Record<string, unknown>;
    expect(look.Name).toBe("Adobe Color");
    expect((look.Parameters as Record<string, unknown>).LookTable).toBe("E1095149FDB39D7A057BAB208837E2E1");
    expect(preset.settings.LookTable).toBeUndefined();
  });

  it("reads the element form with a non-standard namespace prefix", () => {
    const preset = parseXmpPreset(read("camera-raw-element-form.xmp"), "Moody B&W.xmp");
    expect(preset.name).toBe("Moody B&W");
    expect(preset.settings.Exposure2012).toBe("-0.50");
    expect(preset.settings.ConvertToGrayscale).toBe("True");
    expect(preset.settings.ToneCurvePV2012).toEqual(["0, 0", "128, 140", "255, 255"]);
    const gradients = preset.settings.GradientBasedCorrections as Array<Record<string, unknown>>;
    expect(gradients).toHaveLength(1);
    expect(gradients[0].LocalExposure2012).toBe("-0.6");
    const masks = gradients[0].CorrectionMasks as Array<Record<string, unknown>>;
    expect(masks[0].ZeroY).toBe("0.6");
  });

  it("rejects XMP without camera raw settings", () => {
    expect(() =>
      parseXmpPreset('<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"/></x:xmpmeta>'),
    ).toThrow(/no Camera Raw/);
  });
});

describe("Lightroom → internal conversion", () => {
  it("maps a full Lightroom Classic preset and reports every key", () => {
    const lr = parseXmpPreset(read("lightroom-classic-warm-film.xmp"));
    const { settings, report } = convertLightroomSettings(lr.settings);

    expect(settings.light).toEqual({ exposure: 0.35, contrast: -12, highlights: -40, shadows: 25, whites: 8, blacks: -10 });
    expect(settings.whiteBalance).toEqual({ temperature: 12, tint: -4, mode: "custom" });
    expect(settings.toneCurve?.master).toEqual([
      { x: 0, y: 18 },
      { x: 64, y: 60 },
      { x: 192, y: 200 },
      { x: 255, y: 245 },
    ]);
    expect(settings.toneCurve?.blue?.[0]).toEqual({ x: 0, y: 10 });
    expect(settings.colorMixer?.green).toEqual({ hue: 20, saturation: -35, luminance: -10 });
    expect(settings.colorGrading?.shadows).toEqual({ hue: 210, saturation: 12, luminance: 0 });
    expect(settings.colorGrading?.midtones).toEqual({ hue: 30, saturation: 6, luminance: 0 });
    expect(settings.colorGrading?.balance).toBe(10);
    expect(settings.calibration?.blueSaturation).toBe(15);
    expect(settings.effects?.grain).toEqual({ amount: 20, size: 25, roughness: 50 });
    expect(settings.profile).toBe("standard");

    // Every input key is accounted for exactly once.
    const keys = report.entries.map((e) => e.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.sort()).toEqual(Object.keys(lr.settings).sort());

    // Profile and Look are reported honestly.
    // Lightroom stores "Adobe Color" as CameraProfile="Adobe Standard" plus a Look of that name.
    expect(report.entries.find((e) => e.key === "CameraProfile")?.level).toBe("partial");
    expect(report.entries.find((e) => e.key === "Look")?.level).toBe("partial");
    expect(report.entries.find((e) => e.key === "Look")?.mappedTo).toEqual(["profile", "profileAmount"]);
    expect(report.entries.find((e) => e.key === "Exposure2012")?.level).toBe("full");
    expect(report.overall).toBe("partial");
  });

  it("flags partial, profile-dependent, Lightroom-only and unknown settings", () => {
    const lr = parseXmpPreset(read("camera-raw-element-form.xmp"));
    const { settings, adaptive, report } = convertLightroomSettings(lr.settings);
    const level = (key: string) => report.entries.find((e) => e.key === key)?.level;

    expect(settings.blackAndWhite?.enabled).toBe(true);
    expect(settings.blackAndWhite?.mix).toEqual({ red: -20, blue: 30 });
    expect(adaptive.autoWhiteBalance).toBe(true);
    expect(level("WhiteBalance")).toBe("partial");
    // Auto wins over the temperature Lightroom measured for its own sample photo.
    expect(settings.whiteBalance?.mode).toBe("auto");
    expect(settings.whiteBalance?.temperature).toBeUndefined();
    expect(level("Temperature")).toBe("metadata");
    expect(settings.crop).toEqual({ top: 0.1, left: 0.05, bottom: 0.9, right: 0.95, angle: 1.5 });
    expect(level("LensProfileEnable")).toBe("requiresProfileFile");
    expect(level("PerspectiveUpright")).toBe("requiresLightroomFeature");
    expect(level("CameraProfile")).toBe("requiresProfile");
    expect(settings.profile).toBe("portrait");
    expect(level("GradientBasedCorrections")).toBe("unsupported");
    const unknown = report.entries.find((e) => e.key === "SomeFutureSetting");
    expect(unknown?.level).toBe("unsupported");
    expect(unknown?.note).toMatch(/kept/);
  });

  it("converts absolute Kelvin relative to 5500 K (warmer above, cooler below)", () => {
    expect(kelvinToIncremental(5500)).toBe(0);
    expect(kelvinToIncremental(7500)).toBeGreaterThan(0);
    expect(kelvinToIncremental(3200)).toBeLessThan(0);
    expect(kelvinToIncremental(2000)).toBe(-100);
  });

  it("uses legacy PV2010 values only when no PV2012 value exists", () => {
    const { settings, report } = convertLightroomSettings({ FillLight: "40", HighlightRecovery: "30", Exposure2012: "+1", Exposure: "+0.5" });
    expect(settings.light?.shadows).toBeCloseTo(28);
    expect(settings.light?.highlights).toBe(-30);
    expect(settings.light?.exposure).toBe(1);
    expect(report.entries.find((e) => e.key === "Exposure")?.level).toBe("metadata");
  });

  it("reports an empty conversion as unsupported", () => {
    expect(convertLightroomSettings({ Foo: "1" }).report.overall).toBe("unsupported");
  });
});

describe("LRTemplate reader", () => {
  it("parses Lua table literals including comments, bracket keys and escapes", () => {
    expect(parseLuaTable('s = { a = 1, b = "x\\"y", c = { 1, 2, 3 }, ["d e"] = true, f = nil }')).toEqual({
      a: 1,
      b: 'x"y',
      c: [1, 2, 3],
      "d e": true,
    });
  });

  it("reads a legacy develop preset with a flat curve list", () => {
    const preset = parseLrTemplate(read("legacy-matte.lrtemplate"), "legacy-matte.lrtemplate");
    expect(preset.name).toBe("Matte Blue");
    expect(preset.uuid).toBe("9A8B7C6D-5E4F-4A3B-2C1D-0E9F8A7B6C5D");
    const { settings } = convertLightroomSettings(preset.settings);
    expect(settings.light?.blacks).toBe(15);
    expect(settings.toneCurve?.master).toEqual([
      { x: 0, y: 35 },
      { x: 80, y: 75 },
      { x: 255, y: 240 },
    ]);
    expect(settings.colorGrading?.shadows).toEqual({ hue: 215, saturation: 20 });
  });

  it("rejects non-develop templates with a clear message", () => {
    expect(() => parseLrTemplate('s = { title = "Export", type = "Export", value = {} }')).toThrow(/Export/);
  });
});

describe("DNG presets", () => {
  it("reads the XMP packet from TIFF tag 700", () => {
    const dng = buildDngWithXmp(read("lightroom-classic-warm-film.xmp"));
    expect(detectFormat("photo.dng", dng)).toBe("dng");
    const preset = parseDngPreset(dng, "Sunset.dng");
    expect(preset.name).toBe("Warm Film 01");
    expect(preset.settings.Highlights2012).toBe("-40");
  });

  it("explains when a DNG has no settings", () => {
    const dng = buildDngWithXmp("");
    expect(() => parseDngPreset(dng.subarray(0, 8 + 2 + 2 * 12 + 4))).toThrow();
  });
});

describe("Preset import pipeline", () => {
  it("imports XMP, LRTemplate, DNG and nested ZIP files, ignoring archive clutter", () => {
    const xmp = strToU8(read("lightroom-classic-warm-film.xmp"));
    const zip = zipSync({
      "My Presets/Film/warm.xmp": xmp,
      "My Presets/Legacy/matte.lrtemplate": strToU8(read("legacy-matte.lrtemplate")),
      "__MACOSX/My Presets/._warm.xmp": new Uint8Array([0, 1, 2]),
      "My Presets/readme.txt": strToU8("hello"),
      "inner.zip": zipSync({ "bw.xmp": strToU8(read("camera-raw-element-form.xmp")) }),
    });
    const results = importPresetFiles([
      { name: "collection.zip", bytes: zip },
      { name: "sunset.dng", bytes: buildDngWithXmp(read("camera-raw-element-form.xmp")) },
      { name: "notes.pdf", bytes: strToU8("%PDF-1.4") },
    ]);

    const imported = results.filter((r) => r.status === "imported");
    expect(imported.map((r) => r.preset!.name).sort()).toEqual(["Matte Blue", "Warm Film 01", "bw", "sunset"]);
    expect(imported.find((r) => r.preset!.name === "Matte Blue")?.preset?.group).toBe("Legacy");
    expect(imported.find((r) => r.preset!.name === "Warm Film 01")?.preset?.group).toBe("Film Looks");
    expect(results.find((r) => r.path === "notes.pdf")?.status).toBe("skipped");
    // Originals are kept byte-for-byte.
    expect(imported.find((r) => r.path.endsWith("warm.xmp"))?.originalBytes).toEqual(xmp);
    // Lightroom source settings are kept verbatim.
    expect(imported[0].preset?.source?.lightroomSettings).toBeDefined();
  });

  it("reports corrupt files without stopping the batch", () => {
    const results = importPresetFiles([
      { name: "broken.xmp", bytes: strToU8("<x:xmpmeta><rdf:RDF><unclosed") },
      { name: "good.lrtemplate", bytes: strToU8(read("legacy-matte.lrtemplate")) },
    ]);
    expect(results[0].status).toBe("failed");
    expect(results[0].error).toBeTruthy();
    expect(results[1].status).toBe("imported");
  });
});

describe("Applying presets", () => {
  const lr = parseXmpPreset(read("lightroom-classic-warm-film.xmp"));
  const { settings } = convertLightroomSettings(lr.settings);

  it("applies preset values at 100 %", () => {
    const out = applyPreset(defaultSettings(), { settings }, 1);
    expect(out.light.exposure).toBeCloseTo(0.35);
    expect(out.colorMixer.green.saturation).toBe(-35);
    expect(out.toneCurve.master[0]).toEqual({ x: 0, y: 18 });
    // Values the preset does not define are untouched.
    expect(out.geometry.scale).toBe(100);
  });

  it("scales the change with the amount slider and never interpolates hue angles", () => {
    const base = defaultSettings();
    const half = applyPreset(base, { settings }, 0.5);
    expect(half.light.highlights).toBe(-20);
    expect(half.toneCurve.master[0].y).toBe(9);
    expect(half.colorGrading.shadows.hue).toBe(210);
    expect(half.colorGrading.shadows.saturation).toBe(6);
    const none = applyPreset(base, { settings }, 0);
    expect(none).toEqual(base);
    const double = applyPreset(base, { settings }, 2);
    expect(double.light.highlights).toBe(-80);
    expect(double.light.contrast).toBe(-24);
  });

  it("scales colour-mixer hue shifts (not angles) with the amount", () => {
    const base = defaultSettings();
    const out = applyPreset(base, { settings: { colorMixer: { red: { hue: 40, saturation: 40 } } } }, 0.5);
    expect(out.colorMixer.red.hue).toBe(20);
    expect(out.colorMixer.red.saturation).toBe(20);
  });

  it("keeps the photo's own curve shape when blending curves at partial amounts", () => {
    const base = defaultSettings();
    base.toneCurve.master = [
      { x: 0, y: 0 },
      { x: 64, y: 40 },
      { x: 192, y: 215 },
      { x: 255, y: 255 },
    ];
    const preset = { toneCurve: { master: [{ x: 0, y: 20 }, { x: 255, y: 255 }] } };
    const out = applyPreset(base, { settings: preset }, 0.5);
    const at = (x: number) => out.toneCurve.master.find((p) => p.x === x)?.y;
    expect(at(64)).toBeLessThan(64); // the S-curve's dip survives
    expect(at(192)).toBeGreaterThan(192); // and so does its lift
    expect(at(0)).toBeCloseTo(10, 5);
  });

  it("applies measured Auto Tone values for adaptive presets", () => {
    const base = defaultSettings();
    const analysis = {
      whiteBalance: [1, 1, 1] as [number, number, number],
      tone: { exposure: 1, contrast: 10, highlights: -20, shadows: 30, whites: 4, blacks: -6 },
      lateralCa: { red: 0, blue: 0 },
    };
    const out = applyPreset(base, { settings: {}, adaptive: { autoTone: true } }, 1, analysis);
    expect(out.light.exposure).toBe(1);
    expect(out.light.shadows).toBe(30);
    const withoutAnalysis = applyPreset(base, { settings: {}, adaptive: { autoTone: true } }, 1);
    expect(withoutAnalysis.light).toEqual(base.light);
  });

  it("clamps out-of-range results", () => {
    const out = applyPreset(defaultSettings(), { settings: { light: { exposure: 4 } } }, 2);
    expect(out.light.exposure).toBe(5);
  });
});

describe("Own .pepreset format", () => {
  it("round-trips a converted preset including its Lightroom source", () => {
    const [item] = importPresetFiles([{ name: "warm.xmp", bytes: strToU8(read("lightroom-classic-warm-film.xmp")) }]);
    const text = serializePepPreset(item.preset!);
    expect(detectFormat("warm.pepreset", strToU8(text))).toBe("pep");
    const back = parsePepPreset(text);
    expect(back.name).toBe("Warm Film 01");
    expect(back.settings).toEqual(item.preset!.settings);
    expect(back.source?.lightroomSettings).toEqual(item.preset!.source?.lightroomSettings);
    expect(back.id).not.toBe(item.preset!.id);
  });
});

describe("Robustness", () => {
  it("keeps keys named like built-in object properties as ordinary settings", () => {
    const xmp = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
      <rdf:Description xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" crs:Exposure2012="0.5">
        <crs:__proto__><rdf:Description crs:Contrast2012="80"/></crs:__proto__>
        <crs:constructor>1</crs:constructor>
      </rdf:Description></rdf:RDF></x:xmpmeta>`;
    const lr = parseXmpPreset(xmp, "proto.xmp");
    expect(Object.keys(lr.settings).sort()).toEqual(["Exposure2012", "__proto__", "constructor"]);
    const { settings, report } = convertLightroomSettings(lr.settings);
    expect(settings.light?.contrast).toBeUndefined();
    expect(report.entries.map((e) => e.key).sort()).toEqual(["Exposure2012", "__proto__", "constructor"]);
    expect(report.entries.every((e) => typeof e.level === "string")).toBe(true);
  });

  it("reads localised ZSTR/LOC titles in LRTemplates", () => {
    const src = `s = { id = "X", title = ZSTR "$$$/AgPreset/Warm=Warm Film", type = "Develop",
      value = { settings = { Exposure2012 = 0.2, PresetName = LOC "$$$/Name=Warm" } } }`;
    const lr = parseLrTemplate(src, "warm.lrtemplate");
    expect(lr.name).toBe("Warm Film");
    expect(lr.settings.PresetName).toBe("Warm");
  });

  it("applies ZIP limits across nested archives, not per archive", () => {
    const xmp = strToU8(read("lightroom-classic-warm-film.xmp"));
    const inner: Record<string, Uint8Array> = {};
    for (let i = 0; i < 40; i++) inner[`p${i}.xmp`] = xmp;
    const innerZip = zipSync(inner);
    const outer: Record<string, Uint8Array> = {};
    for (let i = 0; i < 10; i++) outer[`inner${i}.zip`] = innerZip;
    // A small entry limit keeps the test fast: each inner archive (40) fits, all of them (400) do not.
    const saved = IMPORT_LIMITS.maxZipEntries;
    IMPORT_LIMITS.maxZipEntries = 100;
    try {
      const items = importPresetFiles([{ name: "bomb.zip", bytes: zipSync(outer) }]);
      const imported = items.filter((i) => i.status === "imported").length;
      expect(imported).toBeGreaterThan(0);
      expect(imported).toBeLessThanOrEqual(100);
      expect(items.some((i) => i.status === "failed" && /too large/.test(i.error ?? ""))).toBe(true);
    } finally {
      IMPORT_LIMITS.maxZipEntries = saved;
    }
  });

  it("rejects prototype keys and wrong types in .pepreset files", () => {
    const text = JSON.stringify({
      format: "pep-preset",
      version: 1,
      preset: {
        name: "evil",
        settings: JSON.parse('{"__proto__":{"toString":"pwned"},"light":{"exposure":"9","contrast":20,"bogus":1}}'),
      },
    });
    const preset = parsePepPreset(text);
    expect(Object.keys(preset.settings)).toEqual(["light"]);
    expect(preset.settings.light).toEqual({ contrast: 20 });
    applyPreset(defaultSettings(), preset, 1);
    expect(typeof Object.prototype.toString).toBe("function");
    expect(() => applyPreset(defaultSettings(), { settings: JSON.parse('{"__proto__":{"x":1}}') }, 1)).not.toThrow();
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });

  it("recomputes the report of Lightroom-derived .pepreset files", () => {
    const [item] = importPresetFiles([{ name: "warm.xmp", bytes: strToU8(read("lightroom-classic-warm-film.xmp")) }]);
    const tampered = JSON.parse(serializePepPreset(item.preset!));
    tampered.preset.compatibility = { overall: "full", entries: [], counts: {} };
    const [again] = importPresetFiles([{ name: "warm.pepreset", bytes: strToU8(JSON.stringify(tampered)) }]);
    expect(again.preset?.compatibility?.overall).toBe("partial");
  });

  it("keeps long Lightroom curves through a .pepreset round trip", () => {
    const curve = Array.from({ length: 100 }, (_, i) => `${Math.round((i * 255) / 99)}, ${Math.round((i * 255) / 99)}`);
    const preset = presetFromLightroom({ name: "long", supportsAmount: true, settings: { ToneCurvePV2012: curve } }, "xmp", "long.xmp");
    expect(preset.settings.toneCurve?.master).toHaveLength(100);
    const again = parsePepPreset(serializePepPreset(preset));
    expect(again.settings.toneCurve?.master).toHaveLength(100);
  });

  it("does not claim full support for Lightroom presets whose source data is missing", () => {
    const text = JSON.stringify({ format: "pep-preset", version: 1, preset: { name: "x", settings: {}, source: { format: "xmp", fileName: "x.xmp" } } });
    expect(parsePepPreset(text).compatibility?.overall).toBe("partial");
  });

  it("maps the Look amount of Adobe profiles to the profile amount", () => {
    const { settings } = convertLightroomSettings({ CameraProfile: "Adobe Standard", Look: { Name: "Adobe Vivid", Amount: "0.5" } });
    expect(settings.profile).toBe("vivid");
    expect(settings.profileAmount).toBe(50);
  });

  it("badges this app's own presets as fully supported", () => {
    const [item] = importPresetFiles([{ name: "warm.xmp", bytes: strToU8(read("lightroom-classic-warm-film.xmp")) }]);
    const own = { ...item.preset!, compatibility: undefined, source: undefined };
    const [mine] = importPresetFiles([{ name: "mine.pepreset", bytes: strToU8(serializePepPreset(own)) }]);
    expect(mine.preset?.compatibility?.overall).toBe("full");
  });
});
