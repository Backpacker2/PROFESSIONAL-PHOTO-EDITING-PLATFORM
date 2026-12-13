import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { expect, test } from "./fixtures";
import type { Locator, Page } from "@playwright/test";
import { importFiles, openApp } from "./helpers";

/**
 * Develop renders from a copy of at most 2560 px. Zoomed in, the part on screen is rendered
 * again from the full-resolution original: at 100 % every screen pixel shows its own pixel of
 * the photo, in the right place, and follows edits and panning.
 */

const WIDTH = 4000;
const HEIGHT = 2500;

/**
 * The test photo's grey value at (x, y): a gradient from left to right (shows where a part
 * belongs) plus a one-pixel checkerboard (only the photo's own pixels show it: the 2560 px
 * preview blurs it to an even grey, and a part placed one pixel off shows it inverted).
 */
const photoValue = (x: number, y: number) => 40 + Math.round((140 * x) / WIDTH) + ((x + y) % 2 === 1 ? 60 : 0);

/** The test photo as an 8-bit greyscale PNG. */
/** A second photo: the first one mirrored left to right. */
const mirroredValue = (x: number, y: number) => photoValue(WIDTH - 1 - x, y);

function photoPng(value: (x: number, y: number) => number): Buffer {
  const raw = Buffer.alloc((WIDTH + 1) * HEIGHT);
  for (let y = 0; y < HEIGHT; y++) {
    raw[y * (WIDTH + 1)] = 0; // filter: none
    for (let x = 0; x < WIDTH; x++) raw[y * (WIDTH + 1) + 1 + x] = value(x, y);
  }
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(WIDTH, 0);
  header.writeUInt32BE(HEIGHT, 4);
  header.set([8, 0, 0, 0, 0], 8); // 8 bits, greyscale, deflate, adaptive filtering, no interlace
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

interface DetailOnScreen {
  /** Mean absolute difference (0–255) between the screen and the photo pixels the detail places there. */
  meanDiff: number;
  /** Mean step between horizontally neighbouring screen pixels (the checkerboard shows as ~60). */
  contrast: number;
  /** Mean grey on screen. */
  mean: number;
  /** Where the detail canvas is, against where the preview puts the same output pixel (CSS px). */
  offset: number;
}

type Expected = (x: number, y: number) => number;

/**
 * Reads a 160 × 120 CSS px area at the centre of the viewport from a screenshot and compares it
 * with the output pixels the detail canvas places there. `expected` gives those pixels' grey
 * values for an output rectangle (by default the unedited photo).
 */
async function detailOnScreen(
  page: Page,
  detail: Locator,
  expected: (rect: { x: number; y: number; width: number; height: number }) => Promise<Expected> = async () => photoValue,
): Promise<DetailOnScreen> {
  const viewport = (await page.getByTestId("viewport").boundingBox())!;
  const box = (await detail.boundingBox())!;
  const preview = (await page.getByTestId("develop-canvas").boundingBox())!;
  const [wx, wy, ww] = (await detail.getAttribute("data-window"))!.split(",").map(Number);
  const [outW] = (await detail.getAttribute("data-output"))!.split(",").map(Number);
  const clip = { x: Math.round(viewport.x + viewport.width / 2 - 80), y: Math.round(viewport.y + viewport.height / 2 - 60), width: 160, height: 120 };
  const shot = (await page.screenshot({ clip })).toString("base64");
  const screen = await page.evaluate(async (b64) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: "image/png" }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(bitmap, 0, 0);
    return { width: bitmap.width, data: Array.from(ctx.getImageData(0, 0, bitmap.width, bitmap.height).data) };
  }, shot);
  const pxPerOut = box.width / ww; // CSS px per output pixel
  const outX = (x: number) => wx + Math.floor((clip.x + x + 0.5 - box.x) / pxPerOut);
  const outY = (y: number) => wy + Math.floor((clip.y + y + 0.5 - box.y) / pxPerOut);
  const value = await expected({ x: outX(0), y: outY(0), width: outX(clip.width - 1) - outX(0) + 1, height: outY(clip.height - 1) - outY(0) + 1 });
  let diff = 0;
  let contrast = 0;
  let sum = 0;
  let n = 0;
  for (let y = 0; y < clip.height; y++) {
    for (let x = 0; x < clip.width; x++) {
      const g = screen.data[(y * screen.width + x) * 4 + 1];
      diff += Math.abs(g - value(outX(x), outY(y)));
      if (x > 0) contrast += Math.abs(g - screen.data[(y * screen.width + x - 1) * 4 + 1]);
      sum += g;
      n++;
    }
  }
  // The preview canvas spans the whole output: output pixel wx lies at preview.x + wx · (its width / output width).
  const offset = Math.abs(box.x - (preview.x + (wx * preview.width) / outW));
  return { meanDiff: diff / n, contrast: contrast / n, mean: sum / n, offset };
}

/** Exports the photo as a full-size PNG and returns a lookup of its grey values in a rectangle. */
async function exportedRegion(page: Page): Promise<(rect: { x: number; y: number; width: number; height: number }) => Promise<Expected>> {
  await page.keyboard.press("Control+Shift+E");
  const dialog = page.getByRole("dialog", { name: /^Export/ });
  await expect(dialog).toBeVisible();
  await page.getByLabel("Format").selectOption("png");
  const download = page.waitForEvent("download", { timeout: 120_000 });
  await dialog.getByTestId("start-export").click();
  const b64 = readFileSync(await (await download).path()).toString("base64");
  const job = page.getByTestId("export-job").first();
  await expect(job).toHaveAttribute("data-status", "done", { timeout: 60_000 });
  await job.getByRole("button", { name: "Dismiss" }).click();
  return async (rect) => {
    const region = await page.evaluate(
      async ({ b64, rect }) => {
        const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: "image/png" }), { colorSpaceConversion: "none" });
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(bitmap, 0, 0);
        const data = ctx.getImageData(rect.x, rect.y, rect.width, rect.height).data;
        return Array.from({ length: rect.width * rect.height }, (_, i) => data[i * 4 + 1]);
      },
      { b64, rect },
    );
    return (x, y) => region[(y - rect.y) * rect.width + (x - rect.x)];
  };
}

test("zoomed in, Develop shows the photo's own pixels, in place, and follows edits and panning", async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  await openApp(page);
  const file = testInfo.outputPath("detail-photo.png");
  const mirrored = testInfo.outputPath("detail-mirrored.png");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, photoPng(photoValue));
  writeFileSync(mirrored, photoPng(mirroredValue));
  await importFiles(page, [file, mirrored]);
  const tile = (name: string) => page.getByTestId("photo-grid").locator("[data-photo-id]").filter({ has: page.locator(`img[alt="${name}"]`) });
  await tile("detail-photo.png").dblclick();
  await expect(page.getByTestId("develop-canvas")).toBeVisible({ timeout: 120_000 });
  const detail = page.getByTestId("detail-canvas");

  // At fit size the preview is shown as it is: no detail.
  await expect(page.getByTestId("zoom-level")).toHaveText("Fit");
  await page.waitForTimeout(500);
  await expect(detail).toBeHidden();

  // Double-click: 100 % of the photo (not of the 2560 px preview).
  const viewport = (await page.getByTestId("viewport").boundingBox())!;
  await page.mouse.dblclick(viewport.x + viewport.width / 2, viewport.y + viewport.height / 2);
  await expect(page.getByTestId("zoom-level")).toHaveText("100 %");
  await expect(detail).toBeVisible({ timeout: 60_000 });
  await expect(detail).toHaveAttribute("data-output", `${WIDTH},${HEIGHT}`);
  const plain = await detailOnScreen(page, detail);
  expect(plain.meanDiff).toBeLessThan(2);
  expect(plain.contrast).toBeGreaterThan(50);
  expect(plain.offset).toBeLessThanOrEqual(1);

  // An edit: the old detail goes at once, the new one shows the edit with the same detail.
  const exposure = page.getByRole("slider", { name: /^Exposure/ });
  await exposure.focus();
  // Records whether the detail canvas is hidden at any moment from here on.
  await detail.evaluate((canvas) => {
    const w = window as unknown as { detailWasHidden: boolean };
    w.detailWasHidden = false;
    new MutationObserver(() => {
      if (canvas.classList.contains("hidden")) w.detailWasHidden = true;
    }).observe(canvas, { attributes: true, attributeFilter: ["class"] });
  });
  await page.keyboard.press("PageUp");
  await expect(page.getByTestId("history-list").locator('[aria-current="step"]')).toContainText("Exposure");
  await expect.poll(() => page.evaluate(() => (window as unknown as { detailWasHidden: boolean }).detailWasHidden)).toBe(true);
  await expect(detail).toBeVisible({ timeout: 30_000 });
  const brighter = await detailOnScreen(page, detail);
  expect(brighter.mean).toBeGreaterThan(plain.mean + 10);
  expect(brighter.contrast).toBeGreaterThan(50);
  await page.keyboard.press("PageDown"); // back to 0 (checked below against the photo itself)

  // Panning: the detail of the new part is rendered and placed there.
  await expect(detail).toBeVisible({ timeout: 30_000 });
  const before = await detail.getAttribute("data-window");
  await page.mouse.move(viewport.x + viewport.width / 2, viewport.y + viewport.height / 2);
  await page.mouse.down();
  await page.mouse.move(viewport.x + viewport.width / 2 + 301, viewport.y + viewport.height / 2 + 137, { steps: 5 });
  await page.mouse.up();
  await expect(detail).not.toHaveAttribute("data-window", before!, { timeout: 30_000 });
  const panned = await detailOnScreen(page, detail);
  expect(panned.meanDiff).toBeLessThan(2);
  expect(panned.contrast).toBeGreaterThan(50);
  expect(panned.offset).toBeLessThanOrEqual(1);

  // Filters that reach across the edge of the part on screen (here Clarity) are rendered
  // with a margin: the detail equals the same pixels of a full-resolution export.
  await page.getByRole("slider", { name: /^Clarity/ }).focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press("PageUp");
  await expect(page.getByTestId("history-list").locator('[aria-current="step"]')).toContainText("Clarity");
  await expect(detail).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("viewport").click({ position: { x: 5, y: 5 } });
  const exported = await exportedRegion(page);
  await expect(detail).toBeVisible({ timeout: 30_000 });
  const filtered = await detailOnScreen(page, detail, exported);
  expect(filtered.meanDiff).toBeLessThan(1);
  expect(filtered.offset).toBeLessThanOrEqual(1);
  // Clarity changed it (the comparison with the unedited photo would fail).
  expect((await detailOnScreen(page, detail)).meanDiff).toBeGreaterThan(3);

  // Before / after shows the preview only.
  await page.getByRole("button", { name: /^Before \/ after/ }).click();
  await expect(detail).toBeHidden();
  await page.getByRole("button", { name: /^Before \/ after/ }).click();

  // Another photo: its own detail, never the previous photo's.
  await page.getByRole("button", { name: "library" }).click();
  await tile("detail-mirrored.png").dblclick();
  await expect(page.getByTestId("develop-canvas")).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId("zoom-level")).toHaveText("Fit");
  await expect(detail).toBeHidden();
  await page.mouse.dblclick(viewport.x + viewport.width / 2, viewport.y + viewport.height / 2);
  await expect(page.getByTestId("zoom-level")).toHaveText("100 %");
  await expect(detail).toBeVisible({ timeout: 60_000 });
  const other = await detailOnScreen(page, detail, async () => mirroredValue);
  expect(other.meanDiff).toBe(0);
  expect(other.offset).toBeLessThanOrEqual(1);
});
