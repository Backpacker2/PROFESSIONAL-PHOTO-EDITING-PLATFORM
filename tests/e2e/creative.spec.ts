import { expect, test } from "./fixtures";
import type { Page } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { importFiles, openApp } from "./helpers";

/** A mid-grey photo (sRGB 90), written as a lossless PNG. */
async function makeGreyPhoto(page: Page): Promise<string> {
  const dataUrl = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 480;
    c.height = 320;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "rgb(90,90,90)";
    ctx.fillRect(0, 0, 480, 320);
    return c.toDataURL("image/png");
  });
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "creative-")), "grey.png");
  fs.writeFileSync(file, Buffer.from(dataUrl.split(",")[1], "base64"));
  return file;
}

/** Mean RGB of a 5 × 5 block of the develop canvas at fraction (fx, fy) of its size. */
async function rgbAt(page: Page, fx: number, fy: number): Promise<number[]> {
  return page.getByTestId("develop-canvas").evaluate(
    (canvas: HTMLCanvasElement, [x, y]) => {
      const c = document.createElement("canvas");
      c.width = canvas.width;
      c.height = canvas.height;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(canvas, 0, 0);
      const d = ctx.getImageData(Math.round(x * canvas.width) - 2, Math.round(y * canvas.height) - 2, 5, 5).data;
      const sum = [0, 0, 0];
      for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) sum[k] += d[i + k] / 25;
      return sum;
    },
    [fx, fy],
  );
}

async function setValue(page: Page, label: string, value: string) {
  await page.getByRole("button", { name: `Edit ${label} value` }).click();
  await page.getByRole("textbox", { name: `${label} value` }).fill(value);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("history-list").locator('[aria-current="step"]')).toContainText(label.split(" ")[0]);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

test.beforeEach(async ({ page }) => {
  await openApp(page);
});

test("Creative: a light leak warms the edge it comes from, duotone tints the photo, and the look is stored", async ({ page }) => {
  await importFiles(page, [await makeGreyPhoto(page)]);
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().dblclick();
  await expect(page.getByTestId("develop-canvas")).toBeVisible({ timeout: 60_000 });
  await page.getByTestId("creative-section").getByRole("button", { name: /^Creative/ }).click();

  const before = await rgbAt(page, 0.97, 0.5);
  expect(Math.max(...before) - Math.min(...before)).toBeLessThan(3); // neutral grey

  // Light from the right (0°), orange (25°).
  await setValue(page, "Light leak amount", "100");
  const right = await rgbAt(page, 0.97, 0.5);
  const left = await rgbAt(page, 0.03, 0.5);
  expect(right[0] - before[0]).toBeGreaterThan(40);
  expect(right[0] - right[2]).toBeGreaterThan(40); // warm
  expect(Math.abs(left[0] - before[0])).toBeLessThan(3); // the far edge is untouched

  // Light from the left instead.
  await setValue(page, "Light leak from", "180");
  expect((await rgbAt(page, 0.03, 0.5))[0] - before[0]).toBeGreaterThan(40);
  expect(Math.abs((await rgbAt(page, 0.97, 0.5))[0] - before[0])).toBeLessThan(3);

  // Duotone on top: the grey midtones turn toward the shadow/highlight hues (blue to amber by default).
  await setValue(page, "Light leak amount", "0");
  await setValue(page, "Duotone amount", "100");
  const toned = await rgbAt(page, 0.5, 0.5);
  expect(Math.max(...toned) - Math.min(...toned)).toBeGreaterThan(10);

  // Stored with the edit.
  await page.reload();
  await expect(page.getByText("Opening catalog…")).toHaveCount(0, { timeout: 60_000 });
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().dblclick();
  await expect(page.getByTestId("develop-canvas")).toBeVisible({ timeout: 60_000 });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const again = await rgbAt(page, 0.5, 0.5);
  for (let k = 0; k < 3; k++) expect(Math.abs(again[k] - toned[k])).toBeLessThan(3);
});

/** A photo of vertical stripes, 8 px light and 8 px dark, written as a lossless PNG. */
async function makeStripedPhoto(page: Page): Promise<string> {
  const dataUrl = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 480;
    c.height = 320;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "rgb(40,40,40)";
    ctx.fillRect(0, 0, 480, 320);
    ctx.fillStyle = "rgb(200,200,200)";
    for (let x = 0; x < 480; x += 16) ctx.fillRect(x, 0, 8, 320);
    return c.toDataURL("image/png");
  });
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "creative-")), "stripes.png");
  fs.writeFileSync(file, Buffer.from(dataUrl.split(",")[1], "base64"));
  return file;
}

/** Brightest minus darkest green value along the middle half of the develop canvas's row at fraction fy. */
async function rowContrast(page: Page, fy: number): Promise<number> {
  return page.getByTestId("develop-canvas").evaluate((canvas: HTMLCanvasElement, y) => {
    const c = document.createElement("canvas");
    c.width = canvas.width;
    c.height = canvas.height;
    const ctx = c.getContext("2d")!;
    ctx.drawImage(canvas, 0, 0);
    const d = ctx.getImageData(Math.round(canvas.width / 4), Math.round(y * canvas.height), Math.round(canvas.width / 2), 1).data;
    let lo = 255;
    let hi = 0;
    for (let i = 1; i < d.length; i += 4) {
      lo = Math.min(lo, d[i]);
      hi = Math.max(hi, d[i]);
    }
    return hi - lo;
  }, fy);
}

test("Creative: tilt-shift keeps a band sharp, blurs the rest, and the band follows its position", async ({ page }) => {
  await importFiles(page, [await makeStripedPhoto(page)]);
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().dblclick();
  await expect(page.getByTestId("develop-canvas")).toBeVisible({ timeout: 60_000 });
  await page.getByTestId("creative-section").getByRole("button", { name: /^Creative/ }).click();
  const sharp = await rowContrast(page, 0.05);
  expect(sharp).toBeGreaterThan(120);

  // The sharp band is at 55 % of the height by default.
  await setValue(page, "Tilt-shift blur", "100");
  expect(await rowContrast(page, 0.55)).toBeGreaterThan(sharp - 5);
  expect(await rowContrast(page, 0.05)).toBeLessThan(sharp * 0.25);

  // Moved to the top: the top is sharp and the bottom blurred.
  await setValue(page, "Tilt-shift focus position", "5");
  expect(await rowContrast(page, 0.05)).toBeGreaterThan(sharp - 5);
  expect(await rowContrast(page, 0.95)).toBeLessThan(sharp * 0.25);
});
