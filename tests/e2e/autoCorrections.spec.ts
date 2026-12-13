import { readFileSync, writeFileSync } from "node:fs";
import { expect, test } from "./fixtures";
import type { Page } from "@playwright/test";
import { checkerboardPng, importFiles, openApp } from "./helpers";

/**
 * Auto white balance and automatic lateral chromatic aberration, on a photo made for the test:
 * a neutral grey checkerboard shot "under warm light" (red raised, blue lowered in linear light)
 * through a "lens" whose red image is 0.3 % larger than green and whose blue image is 0.3 %
 * smaller. Both corrections are measured in the exported pixels.
 */

interface Measured {
  /** Mean red / green and blue / green over the photo (8-bit sRGB values). */
  redRatio: number;
  blueRatio: number;
  /**
   * How much larger the red and blue images are than green (0.003 = 0.3 %), as a least-squares
   * fit at edges: a channel magnified by s differs from green by about −s · r · (radial slope of
   * green). Blur differences between the channels are symmetric across an edge and do not count.
   */
  redScale: number;
  blueScale: number;
  /** Median |R − G| down the left and right columns (red, shifted outwards, is clamped there). */
  border: number;
}

/** Colour balance and lateral colour shift of an exported PNG. */
async function measure(page: Page, png: Buffer): Promise<Measured> {
  return page.evaluate(async (b64) => {
    const blob = new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: "image/png" });
    const bitmap = await createImageBitmap(blob, { colorSpaceConversion: "none" });
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(bitmap, 0, 0);
    const { data, width, height } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    let r = 0;
    let g = 0;
    let b = 0;
    for (let i = 0; i < data.length; i += 4) {
      r += data[i];
      g += data[i + 1];
      b += data[i + 2];
    }
    const redRatio = r / g;
    const blueRatio = b / g;
    const at = (x: number, y: number, c: number) => data[(y * width + x) * 4 + c];
    const cx = width / 2;
    const cy = height / 2;
    let redDot = 0;
    let blueDot = 0;
    let norm = 0;
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const dx = x + 0.5 - cx;
        const dy = y + 0.5 - cy;
        const radius = Math.hypot(dx, dy);
        if (radius < Math.min(cx, cy) * 0.5) continue;
        const slope = (((at(x + 1, y, 1) - at(x - 1, y, 1)) / 2) * dx + ((at(x, y + 1, 1) - at(x, y - 1, 1)) / 2) * dy) / radius;
        const green = at(x, y, 1);
        redDot += (at(x, y, 0) / redRatio - green) * slope * radius;
        blueDot += (at(x, y, 2) / blueRatio - green) * slope * radius;
        norm += slope * slope * radius * radius;
      }
    }
    const border: number[] = [];
    for (let y = 0; y < height; y++) {
      for (const x of [0, width - 1]) border.push(Math.abs(at(x, y, 0) / redRatio - at(x, y, 1)));
    }
    border.sort((p, q) => p - q);
    return { redRatio, blueRatio, redScale: -redDot / norm, blueScale: -blueDot / norm, border: border[border.length >> 1] };
  }, png.toString("base64"));
}

async function exportPng(page: Page): Promise<Buffer> {
  await page.keyboard.press("Control+Shift+E");
  const dialog = page.getByRole("dialog", { name: /^Export/ });
  await expect(dialog).toBeVisible();
  await page.getByLabel("Format").selectOption("png");
  await page.getByLabel("Colour space").selectOption("srgb");
  const download = page.waitForEvent("download");
  await dialog.getByTestId("start-export").click();
  const file = await download;
  const job = page.getByTestId("export-job").first();
  await expect(job).toHaveAttribute("data-status", "done", { timeout: 60_000 });
  await job.getByRole("button", { name: "Dismiss" }).click();
  return readFileSync(await file.path());
}

test("Auto white balance neutralises a colour cast and chromatic aberration removal aligns the colour edges", async ({ page }, testInfo) => {
  await openApp(page);
  const file = testInfo.outputPath("warm-checkerboard.png");
  writeFileSync(file, await checkerboardPng(page, { cast: [1.25, 1, 0.75], magnification: [1.003, 1, 0.997] }));
  await importFiles(page, [file]);
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().dblclick();
  await expect(page.getByTestId("develop-canvas")).toBeVisible({ timeout: 60_000 });

  const asShot = await measure(page, await exportPng(page));
  // The cast is clearly there: red well above green, blue well below.
  expect(asShot.redRatio).toBeGreaterThan(1.05);
  expect(asShot.blueRatio).toBeLessThan(0.9);

  const mode = page.getByLabel("White balance mode");
  await expect(mode.locator('option[value="auto"]')).toBeEnabled();
  await mode.selectOption("auto");
  const history = page.getByTestId("history-list");
  await expect(history.locator('[aria-current="step"]')).toContainText("White balance");
  const neutral = await measure(page, await exportPng(page));
  // The checkerboard is grey: after Auto, red, green and blue are equal within 1.5 %.
  expect(Math.abs(neutral.redRatio - 1)).toBeLessThan(0.015);
  expect(Math.abs(neutral.blueRatio - 1)).toBeLessThan(0.015);

  const optics = page.locator('[data-section="optics"]').getByRole("button", { name: "Optics" });
  if ((await optics.getAttribute("aria-expanded")) === "false") await optics.click();
  const ca = page.getByRole("checkbox", { name: /Remove chromatic aberration/ });
  await ca.check();
  await expect(history.locator('[aria-current="step"]')).toContainText("Remove chromatic aberration");
  const aligned = await measure(page, await exportPng(page));
  // Before, the fit finds the lens's 0.3 % (this checks the measurement itself); after, red and
  // blue lie on green.
  expect(neutral.redScale).toBeGreaterThan(0.002);
  expect(neutral.blueScale).toBeLessThan(-0.002);
  expect(Math.abs(aligned.redScale)).toBeLessThan(0.0005);
  expect(Math.abs(aligned.blueScale)).toBeLessThan(0.0005);
  // Red is read 0.3 % further out than green, beyond the photo in its outer columns: it takes
  // the edge pixel there, so the border gets no coloured line.
  expect(aligned.border).toBeLessThan(15);
  // The colour balance stays. (Resampling softens red's and blue's edges a little, and softened
  // edges raise the mean of sRGB-encoded values, so the ratios move slightly.)
  expect(Math.abs(aligned.redRatio - 1)).toBeLessThan(0.025);
  expect(Math.abs(aligned.blueRatio - 1)).toBeLessThan(0.025);
  console.log(JSON.stringify({ asShot, neutral, aligned }));

  // Undo brings the shift back: the stored edit, not a cached render, decides.
  await page.keyboard.press("Control+z");
  await expect(ca).not.toBeChecked();
  const undone = await measure(page, await exportPng(page));
  expect(undone.redScale).toBeGreaterThan(0.002);
});
