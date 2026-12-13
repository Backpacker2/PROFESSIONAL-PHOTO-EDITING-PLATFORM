import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "./fixtures";
import type { Page } from "@playwright/test";
import { importFiles, openApp } from "./helpers";

/**
 * A photo above the one-piece budget (16 MP) exports through GPU tiles (2048 px plus margins):
 * not through the slow CPU fallback, with every tile in its place, and without seams where
 * tiles meet, also with a filter that reaches across tile edges (Clarity).
 */

const WIDTH = 5200;
const HEIGHT = 3400; // 17.7 MP

/** A 40 px checkerboard of two greys, as PNG bytes (drawn in the browser). */
async function largeCheckerboard(page: Page): Promise<Buffer> {
  const b64 = await page.evaluate(
    async ({ width, height }) => {
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "rgb(40, 40, 40)";
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = "rgb(190, 190, 190)";
      for (let y = 0; y < height; y += 40) for (let x = (y / 40) % 2 === 0 ? 0 : 40; x < width; x += 80) ctx.fillRect(x, y, 40, 40);
      const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
      let binary = "";
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(binary);
    },
    { width: WIDTH, height: HEIGHT },
  );
  return Buffer.from(b64, "base64");
}

async function exportPng(page: Page): Promise<Buffer> {
  await page.keyboard.press("Control+Shift+E");
  const dialog = page.getByRole("dialog", { name: /^Export/ });
  await expect(dialog).toBeVisible();
  await page.getByLabel("Format").selectOption("png");
  const download = page.waitForEvent("download", { timeout: 240_000 });
  await dialog.getByTestId("start-export").click();
  const file = await download;
  const job = page.getByTestId("export-job").first();
  await expect(job).toHaveAttribute("data-status", "done", { timeout: 60_000 });
  await job.getByRole("button", { name: "Dismiss" }).click();
  return readFileSync(await file.path());
}

interface Measured {
  width: number;
  height: number;
  /** Mean absolute difference from the source (0–255). */
  meanDiff: number;
  /**
   * Where tiles meet (columns and rows 2048 and 4096): the largest step between the two pixels
   * across the tile edge beyond the step between the pixels next to it (a seam shows as a jump).
   */
  seam: number;
}

async function measure(page: Page, exported: Buffer, source: Buffer): Promise<Measured> {
  return page.evaluate(
    async ({ out, src }) => {
      const pixels = async (b64: string) => {
        const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: "image/png" }), { colorSpaceConversion: "none" });
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(bitmap, 0, 0);
        return { width: bitmap.width, height: bitmap.height, data: ctx.getImageData(0, 0, bitmap.width, bitmap.height).data };
      };
      const a = await pixels(out);
      const b = await pixels(src);
      let diff = 0;
      for (let i = 0; i < a.data.length; i += 4) diff += Math.abs(a.data[i + 1] - b.data[i + 1]);
      const g = (x: number, y: number) => a.data[(y * a.width + x) * 4 + 1];
      let seam = 0;
      for (const edge of [2048, 4096]) {
        for (let t = 2; t < (edge < a.height ? Math.max(a.width, a.height) : a.height) - 2; t++) {
          if (t < a.height && edge < a.width) {
            const across = Math.abs(g(edge, t) - g(edge - 1, t));
            const beside = Math.max(Math.abs(g(edge - 1, t) - g(edge - 2, t)), Math.abs(g(edge + 1, t) - g(edge, t)));
            seam = Math.max(seam, across - beside);
          }
          if (t < a.width && edge < a.height) {
            const across = Math.abs(g(t, edge) - g(t, edge - 1));
            const beside = Math.max(Math.abs(g(t, edge - 1) - g(t, edge - 2)), Math.abs(g(t, edge + 1) - g(t, edge)));
            seam = Math.max(seam, across - beside);
          }
        }
      }
      return { width: a.width, height: a.height, meanDiff: diff / (a.width * a.height), seam };
    },
    { out: exported.toString("base64"), src: source.toString("base64") },
  );
}

test("a photo above 16 megapixels exports on the GPU in tiles, seamlessly", async ({ page }, testInfo) => {
  test.setTimeout(600_000);
  const cpuFallback: string[] = [];
  page.on("console", (m) => {
    if (m.text().includes("falls back to the CPU renderer")) cpuFallback.push(m.text());
  });
  await openApp(page);
  const source = await largeCheckerboard(page);
  const file = testInfo.outputPath("large-checkerboard.png");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, source);
  await importFiles(page, [file]);
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().click();

  // Unedited: the export is the source again, pixel for pixel where tiles meet.
  const plain = await measure(page, await exportPng(page), source);
  expect(plain).toMatchObject({ width: WIDTH, height: HEIGHT });
  expect(plain.meanDiff).toBeLessThan(0.5);
  expect(plain.seam).toBeLessThanOrEqual(1);

  // Clarity reaches about 3 × 1.2 % of the short side across tile edges.
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().dblclick();
  await expect(page.getByTestId("develop-canvas")).toBeVisible({ timeout: 120_000 });
  const clarity = page.getByRole("slider", { name: /^Clarity/ });
  await clarity.focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press("PageUp");
  await expect(page.getByRole("button", { name: "Edit Clarity value" })).not.toHaveText("0");
  await page.getByRole("button", { name: "library" }).click();
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().click();
  const clear = await measure(page, await exportPng(page), source);
  expect(clear).toMatchObject({ width: WIDTH, height: HEIGHT });
  expect(clear.meanDiff).toBeGreaterThan(1); // Clarity changed the photo
  expect(clear.seam).toBeLessThanOrEqual(1);
  expect(cpuFallback).toEqual([]);
});
