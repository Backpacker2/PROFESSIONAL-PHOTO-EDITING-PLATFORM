import { expect, test } from "./fixtures";
import type { Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { decodePng } from "../support/decodePng";
import { FIXTURES, importFiles, openApp } from "./helpers";

/**
 * Background removal and replacement with the real on-device model (deeplab, "main subject").
 * Needs the test photo (`npm run fixtures`) and the models (`npm run models`); skipped without them.
 */
const PORTRAIT = path.join(FIXTURES, "ai/portrait.jpg");
const MODELS = path.resolve(__dirname, "../../public/models");
const available = fs.existsSync(PORTRAIT) && fs.existsSync(path.join(MODELS, "deeplab_v3.tflite"));

/** Positions in the portrait (820 × 1024): a cheek, curtains on both sides. */
const CHEEK = { x: 0.43, y: 0.225 };
const CURTAIN_LEFT = { x: 0.22, y: 0.15 };
const CURTAIN_RIGHT = { x: 0.76, y: 0.2 };
const POINTS = [CHEEK, CURTAIN_LEFT, CURTAIN_RIGHT];

/** Mean R+G+B (and mean alpha) of 7×7 blocks of an image source drawn on a canvas. */
const measure = (source: CanvasImageSource & { width: number; height: number }, points: Array<{ x: number; y: number }>) => {
  const c = new OffscreenCanvas(source.width, source.height);
  const ctx = c.getContext("2d")!;
  ctx.drawImage(source, 0, 0);
  return points.map((p) => {
    const d = ctx.getImageData(Math.round(p.x * source.width) - 3, Math.round(p.y * source.height) - 3, 7, 7).data;
    let rgb = 0;
    let alpha = 0;
    for (let i = 0; i < d.length; i += 4) {
      rgb += d[i] + d[i + 1] + d[i + 2];
      alpha += d[i + 3];
    }
    return { rgb: rgb / 49, alpha: alpha / 49 };
  });
};

async function onScreen(page: Page) {
  return page.getByTestId("develop-canvas").evaluate(
    (canvas: HTMLCanvasElement, { points, fn }) => (new Function(`return ${fn}`)() as typeof measure)(canvas, points),
    { points: POINTS, fn: measure.toString() },
  );
}

async function exported(page: Page, format: "png" | "jpeg"): Promise<{ file: Buffer; measured: Awaited<ReturnType<typeof measure>> }> {
  await page.keyboard.press("Control+Shift+E");
  const dialog = page.getByRole("dialog", { name: /^Export/ });
  await page.getByLabel("Format").selectOption(format);
  const download = page.waitForEvent("download");
  await dialog.getByTestId("start-export").click();
  const file = fs.readFileSync(await (await download).path());
  await expect(dialog).toHaveCount(0);
  // Playwright defines the function in the page (the page's CSP forbids `new Function` there).
  const fn = await page.evaluateHandle<typeof measure>(`(${measure.toString()})`);
  const measured = await page.evaluate(
    async ({ b64, type, points, fn }) => {
      const blob = new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type });
      const bitmap = await createImageBitmap(blob, { premultiplyAlpha: "none" });
      return fn(bitmap, points);
    },
    { b64: file.toString("base64"), type: `image/${format}`, points: POINTS, fn },
  );
  return { file, measured };
}

test("the background behind the subject is recoloured, removed (transparent PNG) and white in JPEG", async ({ page }) => {
  test.skip(!available, "AI test photo or models missing (npm run fixtures, npm run models)");
  test.setTimeout(300_000);
  await openApp(page);
  await importFiles(page, [PORTRAIT]);
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().dblclick();
  await expect(page.getByTestId("develop-canvas")).toBeVisible({ timeout: 60_000 });
  const section = page.getByTestId("background-section");
  await section.getByRole("button", { name: /^Background/ }).click();
  const history = page.getByTestId("history-list");
  const [cheek, left, right] = await onScreen(page);
  expect(left.rgb).toBeGreaterThan(60); // the curtains are not black to begin with
  expect(right.rgb).toBeGreaterThan(60);

  // Colour: black behind the subject, the face untouched.
  await section.getByRole("radio", { name: "Colour" }).click();
  await section.getByRole("button", { name: "Background black" }).click();
  await expect(history.locator('[aria-current="step"]')).toContainText("Background colour");
  await expect.poll(async () => (await onScreen(page))[1].rgb, { timeout: 90_000 }).toBeLessThan(10);
  await expect(page.getByTestId("ai-pending")).toHaveCount(0);
  let shown = await onScreen(page);
  expect(shown[2].rgb).toBeLessThan(10);
  expect(Math.abs(shown[0].rgb - cheek.rgb)).toBeLessThan(6);

  // Remove: the background is shown over a light checkerboard.
  await section.getByRole("radio", { name: "Remove" }).click();
  await expect(history.locator('[aria-current="step"]')).toContainText("Background: Remove");
  await expect.poll(async () => (await onScreen(page))[1].rgb, { timeout: 30_000 }).toBeGreaterThan(560);
  shown = await onScreen(page);
  expect(shown[2].rgb).toBeGreaterThan(560);
  expect(Math.abs(shown[0].rgb - cheek.rgb)).toBeLessThan(6);

  // After a reload nothing is cached: the export computes the selection itself.
  await page.reload();
  await expect(page.getByText("Opening catalog…")).toHaveCount(0, { timeout: 60_000 });
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().click();
  const { file: pngFile, measured: png } = await exported(page, "png");
  expect(png[0].alpha).toBe(255);
  expect(Math.abs(png[0].rgb - cheek.rgb)).toBeLessThan(12);
  expect(png[1].alpha).toBeLessThan(3);
  expect(png[2].alpha).toBeLessThan(3);
  // The removed background is gone from the file, not only hidden: fully transparent pixels are black.
  const decoded = decodePng(new Uint8Array(pngFile));
  expect(decoded.colourType).toBe(6);
  let transparent = 0;
  let leftover = 0;
  for (let i = 0; i < decoded.bytes.length; i += 4) {
    if (decoded.bytes[i + 3] !== 0) continue;
    transparent++;
    if (decoded.bytes[i] || decoded.bytes[i + 1] || decoded.bytes[i + 2]) leftover++;
  }
  expect(transparent).toBeGreaterThan(decoded.width * decoded.height * 0.1);
  expect(leftover).toBe(0);

  const { measured: jpeg } = await exported(page, "jpeg");
  expect(jpeg[1].rgb).toBeGreaterThan(750);
  expect(jpeg[2].rgb).toBeGreaterThan(750);
  expect(Math.abs(jpeg[0].rgb - cheek.rgb)).toBeLessThan(12);
});
