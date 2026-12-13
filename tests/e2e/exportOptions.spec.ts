import { readFileSync, writeFileSync } from "node:fs";
import { expect, test } from "./fixtures";
import type { Page } from "@playwright/test";
import { checkerboardPng, CR2, importFiles, JPEG_A, JPEG_B, openApp } from "./helpers";

/**
 * Export options the main export spec does not cover: WebP, "original file", JPEG quality,
 * output sharpening, user export presets and cancelling a running export.
 */

test.beforeEach(async ({ page }) => {
  await openApp(page);
});

const exportDialog = (page: Page) => page.getByRole("dialog", { name: /^Export/ });

async function exportWith(page: Page, setup: () => Promise<void>) {
  await page.keyboard.press("Control+Shift+E");
  await expect(exportDialog(page)).toBeVisible();
  await setup();
  const download = page.waitForEvent("download");
  await exportDialog(page).getByTestId("start-export").click();
  const file = await download;
  const job = page.getByTestId("export-job").first();
  await expect(job).toHaveAttribute("data-status", "done", { timeout: 60_000 });
  await job.getByRole("button", { name: "Dismiss" }).click();
  return { name: file.suggestedFilename(), bytes: readFileSync(await file.path()) };
}

interface Decoded {
  width: number;
  height: number;
  /** Mean absolute difference per channel against the reference (0–255). */
  meanDiff: number;
  /** Mean absolute difference between horizontal neighbours: grows when edges are sharpened. */
  edgeEnergy: number;
}

/** Decodes an image file in the browser (no colour management) and compares it with a reference. */
async function decode(page: Page, bytes: Buffer, type: string, reference: Buffer, referenceType: string): Promise<Decoded> {
  return page.evaluate(
    async ({ b64, type, refB64, refType }) => {
      const pixels = async (data: string, mime: string) => {
        const blob = new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: mime });
        const bitmap = await createImageBitmap(blob, { colorSpaceConversion: "none" });
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(bitmap, 0, 0);
        return { width: bitmap.width, height: bitmap.height, data: ctx.getImageData(0, 0, bitmap.width, bitmap.height).data };
      };
      const out = await pixels(b64, type);
      const ref = await pixels(refB64, refType);
      let diff = 0;
      let edges = 0;
      const n = Math.min(out.data.length, ref.data.length);
      for (let i = 0; i < n; i += 4) {
        for (let c = 0; c < 3; c++) {
          diff += Math.abs(out.data[i + c] - ref.data[i + c]);
          if ((i / 4) % out.width < out.width - 1) edges += Math.abs(out.data[i + 4 + c] - out.data[i + c]);
        }
      }
      const samples = (n / 4) * 3;
      return { width: out.width, height: out.height, meanDiff: diff / samples, edgeEnergy: edges / samples };
    },
    { b64: bytes.toString("base64"), type, refB64: reference.toString("base64"), refType: referenceType },
  );
}

test("exports WebP and the original file, and the JPEG quality changes the result", async ({ page }) => {
  await importFiles(page, [JPEG_A]);
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().click();
  const original = readFileSync(JPEG_A);

  // The original file is copied byte for byte, under its own name.
  const copy = await exportWith(page, async () => {
    await page.getByLabel("Format").selectOption("original");
    // An original file has no quality, bit depth or colour space to choose.
    await expect(page.getByLabel("Quality")).toHaveCount(0);
  });
  expect(copy.name).toBe("gradient-a.jpg");
  expect(copy.bytes.equals(original)).toBe(true);

  // WebP: a real WebP container with the photo's size and pixels.
  const webp = await exportWith(page, async () => {
    await page.getByLabel("Format").selectOption("webp");
    await page.getByLabel("Colour space").selectOption("srgb");
    await page.getByLabel("Quality").fill("90");
  });
  expect(webp.name).toBe("gradient-a.webp");
  expect(webp.bytes.subarray(0, 4).toString("latin1")).toBe("RIFF");
  expect(webp.bytes.subarray(8, 12).toString("latin1")).toBe("WEBP");
  const webpPixels = await decode(page, webp.bytes, "image/webp", original, "image/jpeg");
  expect([webpPixels.width, webpPixels.height]).toEqual([1200, 800]);
  expect(webpPixels.meanDiff).toBeLessThan(3);

  // JPEG quality: a low quality gives a much smaller file that is further from the photo.
  const jpegAt = async (quality: string) => {
    const file = await exportWith(page, async () => {
      await page.getByLabel("Format").selectOption("jpeg");
      await page.getByLabel("Colour space").selectOption("srgb");
      await page.getByLabel("Quality").fill(quality);
      await expect(page.getByText(`Quality: ${quality}`)).toBeVisible();
    });
    expect(file.name).toBe("gradient-a.jpg");
    return { size: file.bytes.length, pixels: await decode(page, file.bytes, "image/jpeg", original, "image/jpeg") };
  };
  const low = await jpegAt("10");
  const high = await jpegAt("95");
  expect(low.size).toBeLessThan(high.size * 0.5);
  expect(low.pixels.meanDiff).toBeGreaterThan(high.pixels.meanDiff + 0.5);
  expect(high.pixels.meanDiff).toBeLessThan(2);
});

test("output sharpening raises the contrast at edges, more with High than with Low", async ({ page }, testInfo) => {
  // A photo with hard edges: a grey checkerboard.
  const file = testInfo.outputPath("checkerboard.png");
  const original = await checkerboardPng(page);
  writeFileSync(file, original);
  await importFiles(page, [file]);
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().click();

  const pngWith = async (sharpening: "Off" | "Low" | "High") => {
    const exported = await exportWith(page, async () => {
      await page.getByLabel("Format").selectOption("png");
      await page.getByLabel("Colour space").selectOption("srgb");
      await page.getByRole("radiogroup", { name: "Output sharpening" }).getByRole("radio", { name: sharpening }).click();
    });
    return decode(page, exported.bytes, "image/png", original, "image/png");
  };
  const off = await pngWith("Off");
  const low = await pngWith("Low");
  const high = await pngWith("High");
  // Off leaves the photo as it is (rounding only).
  expect(off.meanDiff).toBeLessThan(0.05);
  // Sharpening steepens the edges: neighbouring pixels differ more, and more so with High.
  // (Measured: edge energy +21 % with Low and +86 % with High.)
  expect(low.edgeEnergy).toBeGreaterThan(off.edgeEnergy * 1.1);
  expect(high.edgeEnergy).toBeGreaterThan(low.edgeEnergy * 1.3);
  expect(high.meanDiff).toBeGreaterThan(low.meanDiff * 2);
});

test("user export presets are saved, kept after a reload, chosen and deleted", async ({ page }) => {
  await importFiles(page, [JPEG_A]);
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().click();

  await page.keyboard.press("Control+Shift+E");
  const dialog = exportDialog(page);
  await page.getByLabel("Format").selectOption("webp");
  await page.getByLabel("Quality").fill("42");
  await page.getByLabel("File name").fill("web-{seq:3}");
  // Cancelling the name prompt saves nothing.
  page.once("dialog", (d) => void d.dismiss());
  await dialog.getByRole("button", { name: "Save as preset" }).click();
  const presets = dialog.getByRole("region", { name: "Export presets" });
  await expect(presets.getByRole("button", { name: "Small WebP" })).toHaveCount(0);
  page.once("dialog", (d) => {
    expect(d.message()).toBe("Export preset name");
    void d.accept("  Small WebP  ");
  });
  await dialog.getByRole("button", { name: "Save as preset" }).click();
  const mine = presets.getByRole("button", { name: "Small WebP", exact: true });
  await expect(mine).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // The preset is stored on the device.
  await page.reload();
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().click();
  await page.keyboard.press("Control+Shift+E");
  await expect(dialog).toBeVisible();
  // A built-in preset first, so choosing ours has to bring its settings back.
  await presets.getByRole("button", { name: "Original files" }).click();
  await expect(page.getByLabel("Format")).toHaveValue("original");
  await presets.getByRole("button", { name: "Small WebP", exact: true }).click();
  await expect(page.getByLabel("Format")).toHaveValue("webp");
  await expect(page.getByLabel("Quality")).toHaveValue("42");
  await expect(page.getByLabel("File name")).toHaveValue("web-{seq:3}");

  // Built-in presets cannot be deleted; ours can, and stays deleted.
  await expect(presets.getByRole("button", { name: "Delete preset Original files" })).toHaveCount(0);
  await presets.getByRole("button", { name: "Delete preset Small WebP" }).click();
  await expect(presets.getByRole("button", { name: "Small WebP", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.reload();
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().click();
  await page.keyboard.press("Control+Shift+E");
  await expect(presets.getByRole("button", { name: "Original files" })).toBeVisible();
  await expect(presets.getByRole("button", { name: "Small WebP", exact: true })).toHaveCount(0);
});

test("a running export can be cancelled: it stops and nothing is downloaded", async ({ page }) => {
  // The RAW file takes seconds to decode, so the job is still running when it is cancelled.
  await importFiles(page, [CR2, JPEG_A, JPEG_B]);
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().click();
  await page.keyboard.press("Control+a");
  let downloads = 0;
  page.on("download", () => downloads++);

  await page.keyboard.press("Control+Shift+E");
  await page.getByLabel("Format").selectOption("jpeg");
  await exportDialog(page).getByTestId("start-export").click();
  const job = page.getByTestId("export-job").first();
  await expect(job).toHaveAttribute("data-status", "running");
  await expect(job).toContainText("0/3");
  await job.getByRole("button", { name: "Cancel export" }).click();
  await expect(job).toHaveAttribute("data-status", "cancelled", { timeout: 60_000 });
  await expect(job).toContainText("Cancelled");
  // A cancelled ZIP job writes nothing: the ZIP is only offered once every photo is in it.
  expect(downloads).toBe(0);
  await expect(job.getByRole("button", { name: "Dismiss" })).toBeVisible();
  await expect(job.getByRole("button", { name: "Cancel export" })).toHaveCount(0);

  // The queue still works after a cancel.
  await job.getByRole("button", { name: "Dismiss" }).click();
  await expect(page.getByTestId("export-job")).toHaveCount(0);
  await page.keyboard.press("Control+Shift+E");
  const download = page.waitForEvent("download");
  await exportDialog(page).getByTestId("start-export").click();
  expect((await download).suggestedFilename()).toMatch(/\.zip$/);
  await expect(page.getByTestId("export-job").first()).toHaveAttribute("data-status", "done", { timeout: 60_000 });
});
