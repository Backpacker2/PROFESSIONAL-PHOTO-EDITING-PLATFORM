import { expect, test } from "./fixtures";
import type { Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import * as UTIF from "utif";
import { CR2, FIXTURES, importFiles, openApp } from "./helpers";

/**
 * Colour consistency: what Develop shows is what an export contains. The screen renders a
 * smaller copy of the photo in sRGB; an export renders the full-size photo in its own colour
 * space. Both are compared as a grid of block means in sRGB (an export in another colour space is
 * converted to sRGB here with the standard formulas), so only resolution-related detail differs.
 */

const PORTRAIT = path.join(FIXTURES, "ai/portrait.jpg");
const GRID = [16, 12] as const;

type Blocks = number[][];
type Space = "srgb" | "displayP3" | "adobeRgb";

/** Linear RGB of a wide-gamut space → linear sRGB (rows of the 3×3 matrix). */
const TO_SRGB: Record<Exclude<Space, "srgb">, number[][]> = {
  // Display P3 (D65) → sRGB.
  displayP3: [
    [1.2249402, -0.2249402, 0],
    [-0.042057, 1.042057, 0],
    [-0.0196376, -0.078636, 1.0982736],
  ],
  // Adobe RGB (1998) → sRGB.
  adobeRgb: [
    [1.3983557, -0.3983557, 0],
    [0, 1, 0],
    [0, -0.0429289, 1.0429289],
  ],
};

/**
 * Mean sRGB (0–255) of each cell of a `grid` over RGBA values 0–`max` in `space`. Each pixel is
 * converted to sRGB first (standard transfer curves and matrices). Runs in Node and, serialised,
 * in the page (so full-size images need not leave the browser): it uses nothing from outside.
 */
function blockMeans(input: {
  data: ArrayLike<number>;
  width: number;
  height: number;
  max: number;
  space: Space;
  grid: readonly [number, number];
  matrix: number[][] | null;
}): Blocks {
  const { data, width, height, max, space, grid, matrix } = input;
  const srgbDecode = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const srgbEncode = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
  const decode = space === "adobeRgb" ? (v: number) => v ** (563 / 256) : srgbDecode;
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  const [gx, gy] = grid;
  const cells: Blocks = [];
  for (let by = 0; by < gy; by++) {
    for (let bx = 0; bx < gx; bx++) {
      const x0 = Math.floor((bx * width) / gx);
      const x1 = Math.floor(((bx + 1) * width) / gx);
      const y0 = Math.floor((by * height) / gy);
      const y1 = Math.floor(((by + 1) * height) / gy);
      const sum = [0, 0, 0];
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * width + x) * 4;
          if (!matrix) {
            for (let c = 0; c < 3; c++) sum[c] += data[i + c] / max;
            continue;
          }
          const l = [decode(data[i] / max), decode(data[i + 1] / max), decode(data[i + 2] / max)];
          for (let c = 0; c < 3; c++) sum[c] += srgbEncode(clamp(matrix[c][0] * l[0] + matrix[c][1] * l[1] + matrix[c][2] * l[2]));
        }
      }
      const n = (x1 - x0) * (y1 - y0);
      cells.push(sum.map((v) => (v / n) * 255));
    }
  }
  return cells;
}

/** Block means of the develop canvas (what the screen shows, sRGB). */
async function screenBlocks(page: Page): Promise<{ blocks: Blocks; size: [number, number] }> {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  // Playwright defines the function in the page (the page's CSP forbids `new Function` there).
  const fn = await page.evaluateHandle<typeof blockMeans>(`(${blockMeans.toString()})`);
  return page.getByTestId("develop-canvas").evaluate(
    (canvas: HTMLCanvasElement, { fn, grid }) => {
      const c = document.createElement("canvas");
      c.width = canvas.width;
      c.height = canvas.height;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(canvas, 0, 0);
      const data = ctx.getImageData(0, 0, c.width, c.height).data;
      const size: [number, number] = [c.width, c.height];
      return { blocks: fn({ data, width: size[0], height: size[1], max: 255, space: "srgb", grid, matrix: null }), size };
    },
    { fn, grid: GRID },
  );
}

/** Block means of an exported PNG in `space`, decoded without colour management. */
async function pngBlocks(page: Page, bytes: Buffer, space: Space): Promise<{ blocks: Blocks; size: [number, number] }> {
  const fn = await page.evaluateHandle<typeof blockMeans>(`(${blockMeans.toString()})`);
  return page.evaluate(
    async ({ b64, fn, grid, space, matrix }) => {
      const blob = new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: "image/png" });
      const bitmap = await createImageBitmap(blob, { colorSpaceConversion: "none" });
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(bitmap, 0, 0);
      const data = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
      const size: [number, number] = [bitmap.width, bitmap.height];
      return { blocks: fn({ data, width: size[0], height: size[1], max: 255, space, grid, matrix }), size };
    },
    { b64: bytes.toString("base64"), fn, grid: GRID, space, matrix: space === "srgb" ? null : TO_SRGB[space] },
  );
}

/** Largest and mean absolute difference between two block grids (0–255 units). */
function difference(a: Blocks, b: Blocks): { max: number; mean: number } {
  let max = 0;
  let sum = 0;
  a.forEach((cell, i) =>
    cell.forEach((v, c) => {
      const d = Math.abs(v - b[i][c]);
      max = Math.max(max, d);
      sum += d;
    }),
  );
  return { max, mean: sum / (a.length * 3) };
}

async function setValue(page: Page, label: string, value: string) {
  await page.getByRole("button", { name: `Edit ${label} value`, exact: true }).first().click();
  await page.getByRole("textbox", { name: `${label} value` }).first().fill(value);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("history-list").locator('[aria-current="step"]')).toContainText(label.split(" ")[0]);
}

async function exportAs(page: Page, setup: (dialog: ReturnType<Page["getByRole"]>) => Promise<void>): Promise<Buffer> {
  await page.keyboard.press("Control+Shift+E");
  const dialog = page.getByRole("dialog", { name: /^Export/ });
  await expect(dialog).toBeVisible();
  await setup(dialog);
  const download = page.waitForEvent("download");
  await dialog.getByTestId("start-export").click();
  const bytes = fs.readFileSync(await (await download).path());
  await expect(dialog).toHaveCount(0);
  return bytes;
}

async function edit(page: Page) {
  await setValue(page, "Exposure", "0.4");
  await setValue(page, "Contrast", "25");
  await setValue(page, "Highlights", "-40");
  await setValue(page, "Shadows", "30");
  await setValue(page, "Temperature", "15");
  await setValue(page, "Vibrance", "30");
  await setValue(page, "Clarity", "20");
}

test.beforeEach(async ({ page }) => {
  await openApp(page);
});

test("an edited photo exports with the colours Develop shows (sRGB, Display P3 and Adobe RGB)", async ({ page }) => {
  test.skip(!fs.existsSync(PORTRAIT), "AI test photo missing (npm run fixtures)");
  test.setTimeout(180_000);
  await importFiles(page, [PORTRAIT]);
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().dblclick();
  await expect(page.getByTestId("develop-canvas")).toBeVisible({ timeout: 60_000 });
  const unedited = await screenBlocks(page);
  await edit(page);
  const screen = await screenBlocks(page);

  const srgb = await pngBlocks(page, await exportAs(page, async () => {
    await page.getByLabel("Format").selectOption("png");
    await page.getByLabel("Colour space").selectOption("srgb");
  }), "srgb");
  expect(srgb.size[0] / srgb.size[1]).toBeCloseTo(screen.size[0] / screen.size[1], 2);
  const p3 = await pngBlocks(page, await exportAs(page, async () => {
    await page.getByLabel("Colour space").selectOption("displayP3");
  }), "displayP3");
  const tiff = await exportAs(page, async () => {
    await page.getByLabel("Format").selectOption("tiff");
    await page.getByLabel("Colour space").selectOption("adobeRgb");
  });
  const [ifd] = UTIF.decode(tiff);
  UTIF.decodeImage(tiff, ifd);
  const [width, height] = [ifd.width as number, ifd.height as number];
  const bits = (ifd.t258 as number[])[0];
  const channels = (ifd.t277 as number[])[0];
  const samples = bits === 16 ? new Uint16Array(ifd.data.buffer, ifd.data.byteOffset, width * height * channels) : ifd.data;
  const rgba = new Float64Array(width * height * 4);
  for (let p = 0; p < width * height; p++) for (let c = 0; c < 3; c++) rgba[p * 4 + c] = samples[p * channels + c];
  const adobe = blockMeans({ data: rgba, width, height, max: bits === 16 ? 65535 : 255, space: "adobeRgb", grid: GRID, matrix: TO_SRGB.adobeRgb });

  const diffs = { srgb: difference(screen.blocks, srgb.blocks), p3: difference(screen.blocks, p3.blocks), adobeRgb: difference(screen.blocks, adobe) };
  console.log(JSON.stringify({ diffs, edit: difference(screen.blocks, unedited.blocks), size: srgb.size, screen: screen.size }));
  // This photo is small enough that Develop renders it at full size: only the colour conversion
  // and its rounding can differ.
  expect(srgb.size).toEqual(screen.size);
  // sRGB is the screen's own space: identical up to float noise. The wide-gamut files are within
  // 1/255: the 8-bit screen and the converted export round differently (the 16-bit TIFF least).
  expect(diffs.srgb.max).toBeLessThan(0.01);
  expect(diffs.p3.max).toBeLessThan(1);
  expect(diffs.adobeRgb.max).toBeLessThan(1);
  // Guard: the edit itself changes the picture far more than that.
  expect(difference(screen.blocks, unedited.blocks).mean).toBeGreaterThan(5);
});

test("a RAW photo exports with the colours Develop shows", async ({ page }) => {
  test.setTimeout(180_000);
  await importFiles(page, [CR2]);
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().dblclick();
  await expect(page.getByTestId("develop-canvas")).toBeVisible({ timeout: 60_000 });
  await edit(page);
  const screen = await screenBlocks(page);
  const out = await pngBlocks(page, await exportAs(page, async () => {
    await page.getByLabel("Format").selectOption("png");
    await page.getByLabel("Colour space").selectOption("srgb");
  }), "srgb");
  const diff = difference(screen.blocks, out.blocks);
  console.log(JSON.stringify({ raw: diff, size: out.size, screen: screen.size }));
  // The screen shows a smaller decode of the RAW file; the export renders the full sensor size, so
  // demosaicing and resampling differ in detail but not in colour.
  expect(out.size[0]).toBeGreaterThan(screen.size[0] * 2);
  expect(diff.mean).toBeLessThan(1);
  expect(diff.max).toBeLessThan(4);
});
