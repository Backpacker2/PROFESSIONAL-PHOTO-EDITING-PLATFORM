import { describe, expect, it } from "vitest";
import type { Photo } from "@/modules/catalog/types";
import { exportFileName } from "./exportPhoto";
import { gpuRenderPlan, needsImageStatistics, ONE_PIECE_PIXELS, sourceSizeForScale } from "./render";
import { defaultSettings } from "@/modules/develop/settings";
import { BUILT_IN_EXPORT_PRESETS, DEFAULT_EXPORT_SETTINGS, effectiveBitDepth, normalizeExportSettings } from "./settings";
import { watermarkLayout } from "./watermark";

describe("normalizeExportSettings", () => {
  it("fills missing fields from the defaults", () => {
    expect(normalizeExportSettings(undefined)).toEqual(DEFAULT_EXPORT_SETTINGS);
    expect(normalizeExportSettings({ format: "png" }).quality).toBe(DEFAULT_EXPORT_SETTINGS.quality);
  });

  it("repairs out-of-range and unknown values", () => {
    const s = normalizeExportSettings({
      format: "bmp" as never,
      quality: 500,
      bitDepth: 12 as never,
      colorSpace: "prophoto" as never,
      resize: { mode: "longEdge", value: -5, dontEnlarge: false },
      watermark: { enabled: true, text: "x", size: 90, opacity: -1, position: "nowhere" as never, color: "red" as never },
      fileName: "  ",
    });
    expect(s.format).toBe("jpeg");
    expect(s.quality).toBe(100);
    expect(s.bitDepth).toBe(8);
    expect(s.colorSpace).toBe("srgb");
    expect(s.resize).toEqual({ mode: "longEdge", value: 0.01, dontEnlarge: false });
    expect(s.watermark).toMatchObject({ size: 25, opacity: 0, position: "bottomRight", color: "white" });
    expect(s.fileName).toBe("{name}");
  });

  it("keeps every built-in preset valid", () => {
    for (const p of BUILT_IN_EXPORT_PRESETS) expect(normalizeExportSettings(p.settings)).toEqual(p.settings);
  });
});

describe("effectiveBitDepth", () => {
  it("writes 16 bits only where the format supports it", () => {
    expect(effectiveBitDepth({ ...DEFAULT_EXPORT_SETTINGS, format: "jpeg", bitDepth: 16 })).toBe(8);
    expect(effectiveBitDepth({ ...DEFAULT_EXPORT_SETTINGS, format: "tiff", bitDepth: 16 })).toBe(16);
  });
});

describe("exportFileName", () => {
  const photo = {
    fileName: "IMG_0042.CR2",
    folder: "2024/Trip",
    metadata: { model: "EOS R5", captureDate: Date.UTC(2024, 5, 15, 14, 30) },
  } as Photo;

  it("applies the template and the format's extension", () => {
    expect(exportFileName(photo, { ...DEFAULT_EXPORT_SETTINGS, fileName: "{date:YYYY-MM-DD}_{seq:3}" }, 7)).toBe("2024-06-15_007.jpg");
    expect(exportFileName(photo, { ...DEFAULT_EXPORT_SETTINGS, format: "tiff" }, 1)).toBe("IMG_0042.tif");
  });

  it("keeps the original extension for original files", () => {
    expect(exportFileName(photo, { ...DEFAULT_EXPORT_SETTINGS, format: "original", fileName: "{camera}-{folder}" }, 1)).toBe("EOS R5-Trip.cr2");
  });
});

describe("watermarkLayout", () => {
  it("places the text with a margin of half its height", () => {
    expect(watermarkLayout(1000, 500, 200, { size: 10, position: "bottomRight" })).toEqual({ x: 775, y: 425, fontSize: 50 });
    expect(watermarkLayout(1000, 500, 200, { size: 10, position: "topLeft" })).toEqual({ x: 25, y: 25, fontSize: 50 });
    expect(watermarkLayout(1000, 500, 200, { size: 10, position: "center" })).toEqual({ x: 400, y: 225, fontSize: 50 });
  });
});

describe("sourceSizeForScale", () => {
  it("decodes at twice the target size when downsizing, and at full size otherwise", () => {
    expect(sourceSizeForScale(6000, 1)).toBe(Infinity);
    expect(sourceSizeForScale(6000, 0.6)).toBe(Infinity);
    expect(sourceSizeForScale(6000, 0.25)).toBe(3000);
  });
});

describe("needsImageStatistics", () => {
  it("is true only for settings that measure the image", () => {
    const s = defaultSettings();
    expect(needsImageStatistics(s)).toBe(false);
    expect(needsImageStatistics({ ...s, effects: { ...s.effects, dehaze: 20 } })).toBe(true);
    expect(needsImageStatistics({ ...s, whiteBalance: { ...s.whiteBalance, mode: "auto" } })).toBe(true);
    expect(needsImageStatistics({ ...s, optics: { ...s.optics, chromaticAberration: 50 } })).toBe(true);
  });
});

describe("gpuRenderPlan", () => {
  it("renders in one piece up to the pixel budget and texture limit, in tiles beyond", () => {
    expect(gpuRenderPlan(4000, 3000, 4000, 3000, 16384)).toBe("one piece");
    expect(gpuRenderPlan(6000, 4000, 6000, 4000, 16384)).toBe("tiles"); // 24 MP: about 1.5 GB of GPU memory in one piece
    expect(ONE_PIECE_PIXELS).toBeLessThan(8000 * 5000);
    expect(gpuRenderPlan(8000, 5000, 8000, 5000, 16384)).toBe("tiles");
    // Over the texture limit on either side, the output or the source (a crop of a large panorama).
    expect(gpuRenderPlan(9000, 1000, 9000, 1000, 8192)).toBe("tiles");
    expect(gpuRenderPlan(3000, 2000, 20000, 4000, 16384)).toBe("tiles");
  });
});
