import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readFileSync } from "node:fs";
import { expect, test } from "./fixtures";
import type { Page } from "@playwright/test";
import { importFiles, openApp } from "./helpers";

const RED = { x: 0.25, y: 0.3 };
const BLUE = { x: 0.75, y: 0.3 };
const GREY = { x: 0.5, y: 0.85 };

/** A lossless test photo: red left half, blue right half, a grey band along the bottom. */
async function makePhoto(page: Page): Promise<string> {
  const dataUrl = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 600;
    c.height = 400;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "rgb(200,40,40)";
    ctx.fillRect(0, 0, 300, 300);
    ctx.fillStyle = "rgb(40,60,200)";
    ctx.fillRect(300, 0, 300, 300);
    ctx.fillStyle = "rgb(128,128,128)";
    ctx.fillRect(0, 300, 600, 100);
    return c.toDataURL("image/png");
  });
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "point-")), "patches.png");
  fs.writeFileSync(file, Buffer.from(dataUrl.split(",")[1], "base64"));
  return file;
}

/** RGB of the develop canvas at a relative position. */
async function screenRgb(page: Page, at: { x: number; y: number }): Promise<number[]> {
  return page.getByTestId("develop-canvas").evaluate((canvas: HTMLCanvasElement, { x, y }) => {
    const c = document.createElement("canvas");
    c.width = canvas.width;
    c.height = canvas.height;
    const ctx = c.getContext("2d")!;
    ctx.drawImage(canvas, 0, 0);
    const d = ctx.getImageData(Math.floor(x * canvas.width), Math.floor(y * canvas.height), 1, 1).data;
    return [d[0], d[1], d[2]];
  }, at);
}

test("Point Color changes only the colour picked on the photo, on screen and in the export", async ({ page }) => {
  await openApp(page);
  const file = await makePhoto(page);
  await importFiles(page, [file]);
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().dblclick();
  await expect(page.getByTestId("develop-canvas")).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: /^Color Mixer/ }).click();
  const panel = page.getByTestId("point-color");
  const redBefore = await screenRgb(page, RED);
  const blueBefore = await screenRgb(page, BLUE);
  const greyBefore = await screenRgb(page, GREY);

  // Escape cancels a pick, and only the pick: the crop tool stays on.
  await page.keyboard.press("r");
  await expect(page.getByTestId("crop-overlay")).toBeVisible();
  await panel.getByRole("button", { name: "Pick a colour" }).click();
  await expect(page.getByTestId("pick-overlay")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("pick-overlay")).toHaveCount(0);
  await expect(page.getByTestId("crop-overlay")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("crop-overlay")).toHaveCount(0);

  // With a menu open during a pick, Escape closes the menu first, then the pick.
  await panel.getByRole("button", { name: "Pick a colour" }).click();
  await page.getByTestId("filmstrip").locator("[data-photo-id]").first().click({ button: "right" });
  await expect(page.getByTestId("photo-menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("photo-menu")).toHaveCount(0);
  await expect(page.getByTestId("pick-overlay")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("pick-overlay")).toHaveCount(0);

  // Pick the red half.
  await panel.getByRole("button", { name: "Pick a colour" }).click();
  const box = (await page.getByTestId("develop-canvas").boundingBox())!;
  await page.mouse.click(box.x + RED.x * box.width, box.y + RED.y * box.height);
  await expect(panel.getByRole("button", { name: "Point color 1" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("history-list").locator('[aria-current="step"]')).toContainText("Point color: add");
  // The swatch shows the colour that was clicked.
  await expect(panel.getByRole("button", { name: "Point color 1" })).toHaveCSS("background-color", `rgb(${redBefore.join(", ")})`);

  // Hue +100 (towards orange), Luminance -40.
  const editor = page.getByTestId("point-color-editor");
  await editor.getByRole("slider", { name: /^Hue/ }).focus();
  await page.keyboard.press("End");
  await editor.getByRole("slider", { name: /^Luminance/ }).fill("-40");
  await editor.getByRole("slider", { name: /^Luminance/ }).dispatchEvent("pointerup");
  await expect(page.getByTestId("history-list").locator('[aria-current="step"]')).toContainText("Point color 1: luminance");

  await expect.poll(async () => (await screenRgb(page, RED))[1]).toBeGreaterThan(redBefore[1] + 15);
  const redAfter = await screenRgb(page, RED);
  expect(redAfter[0]).toBeLessThan(redBefore[0] - 15);
  // The blue half and the grey band are untouched.
  expect(await screenRgb(page, BLUE)).toEqual(blueBefore);
  expect(await screenRgb(page, GREY)).toEqual(greyBefore);

  // The same edit on a device without WebGL2 (the CPU renderer) looks the same. A second tab of
  // this browser shares the catalog; WebGL is switched off there before the app starts.
  const cpuPage = await page.context().newPage();
  await cpuPage.addInitScript(() => {
    for (const proto of [HTMLCanvasElement.prototype, OffscreenCanvas.prototype] as { getContext: (type: string, ...rest: unknown[]) => unknown }[]) {
      const original = proto.getContext;
      proto.getContext = function (this: unknown, type: string, ...rest: unknown[]) {
        return type.startsWith("webgl") ? null : original.call(this, type, ...rest);
      };
    }
  });
  await openApp(cpuPage);
  await cpuPage.getByTestId("photo-grid").locator("[data-photo-id]").first().dblclick();
  await expect(cpuPage.getByText("CPU rendering (no WebGL2 float support)")).toBeVisible({ timeout: 60_000 });
  await expect.poll(async () => (await screenRgb(cpuPage, RED))[1]).toBeGreaterThan(redBefore[1] + 15);
  const cpuRed = await screenRgb(cpuPage, RED);
  const cpuBlue = await screenRgb(cpuPage, BLUE);
  for (let c = 0; c < 3; c++) {
    expect(Math.abs(cpuRed[c] - redAfter[c])).toBeLessThanOrEqual(3);
    expect(Math.abs(cpuBlue[c] - blueBefore[c])).toBeLessThanOrEqual(3);
  }
  await cpuPage.close();

  // The export (its own renderer, at full size) shows the same colours as the screen.
  await page.keyboard.press("Control+Shift+E");
  const dialog = page.getByRole("dialog", { name: /^Export/ });
  await page.getByLabel("Format").selectOption("png");
  await page.getByLabel("Colour space").selectOption("srgb");
  const download = page.waitForEvent("download");
  await dialog.getByTestId("start-export").click();
  const bytes = readFileSync(await (await download).path());
  const exported = await page.evaluate(
    async ({ b64, points }) => {
      const blob = new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: "image/png" });
      const bitmap = await createImageBitmap(blob, { colorSpaceConversion: "none" });
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(bitmap, 0, 0);
      return points.map(({ x, y }) => Array.from(ctx.getImageData(Math.floor(x * bitmap.width), Math.floor(y * bitmap.height), 1, 1).data.slice(0, 3)));
    },
    { b64: bytes.toString("base64"), points: [RED, BLUE] },
  );
  for (let c = 0; c < 3; c++) {
    expect(Math.abs(exported[0][c] - redAfter[c])).toBeLessThanOrEqual(3);
    expect(Math.abs(exported[1][c] - blueBefore[c])).toBeLessThanOrEqual(3);
  }

  // Deleting the colour brings the red back.
  await page.keyboard.press("Escape");
  await panel.getByRole("button", { name: "Delete colour" }).click();
  await expect(panel.getByRole("button", { name: "Point color 1" })).toHaveCount(0);
  await expect.poll(() => screenRgb(page, RED)).toEqual(redBefore);
});
