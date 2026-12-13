import { expect, test } from "./fixtures";
import type { Page } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { importFiles, openApp } from "./helpers";

/** A flat mid-grey 600×400 PNG: edited and unedited halves are easy to tell apart. */
async function makePhoto(page: Page): Promise<string> {
  const dataUrl = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 600;
    c.height = 400;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "rgb(90,90,90)";
    ctx.fillRect(0, 0, 600, 400);
    return c.toDataURL("image/png");
  });
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "split-")), "grey.png");
  fs.writeFileSync(file, Buffer.from(dataUrl.split(",")[1], "base64"));
  return file;
}

/**
 * Grey level on screen at a fraction (fx, fy) of the photo's on-screen box. Reads a real
 * screenshot, so it sees what the user sees: both canvases, the clipping and the divider.
 */
async function screenGrey(page: Page, fx: number, fy = 0.5): Promise<number> {
  const box = (await page.getByTestId("develop-canvas").boundingBox())!;
  const x = Math.round(box.x + fx * box.width);
  const y = Math.round(box.y + fy * box.height);
  const shot = await page.screenshot({ clip: { x: x - 1, y: y - 1, width: 3, height: 3 } });
  return page.evaluate(async (base64) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const c = document.createElement("canvas");
    c.width = image.width;
    c.height = image.height;
    const ctx = c.getContext("2d")!;
    ctx.drawImage(image, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += (d[i] + d[i + 1] + d[i + 2]) / 3;
    return sum / (d.length / 4);
  }, shot.toString("base64"));
}

async function waitForRender(page: Page) {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

test.beforeEach(async ({ page }) => {
  await openApp(page);
});

test("before/after toggle and split view show the unedited photo with the same crop", async ({ page }) => {
  await importFiles(page, [await makePhoto(page)]);
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().dblclick();
  const canvas = page.getByTestId("develop-canvas");
  await expect(canvas).toBeVisible({ timeout: 60_000 });
  const history = page.getByTestId("history-list");

  // Edit: a square crop and much more exposure.
  await page.getByRole("button", { name: /^Crop & Straighten/ }).click();
  await page.getByLabel("Crop aspect").selectOption("1:1");
  await expect(history.locator('[aria-current="step"]')).toContainText("Crop 1:1");
  await page.getByRole("slider", { name: /^Exposure/ }).focus();
  await page.keyboard.press("End");
  await expect(history.locator('[aria-current="step"]')).toContainText("Exposure");
  await page.getByTestId("viewport").click({ position: { x: 5, y: 5 } });
  await waitForRender(page);
  const edited = await screenGrey(page, 0.5);
  expect(edited).toBeGreaterThan(200);

  // The before toggle (\) shows the unedited look, still cropped square.
  await page.keyboard.press("\\");
  await waitForRender(page);
  await expect.poll(() => screenGrey(page, 0.5)).toBeLessThan(140);
  const size = await canvas.evaluate((c: HTMLCanvasElement) => [c.width, c.height]);
  expect(size[0]).toBe(size[1]);
  await page.keyboard.press("\\");
  await expect.poll(() => screenGrey(page, 0.5)).toBeGreaterThan(200);

  // Split view (Y): unedited left of the divider, edited right of it; same frame size.
  await page.keyboard.press("y");
  const divider = page.getByTestId("split-divider");
  await expect(divider).toBeVisible();
  await expect(divider).toHaveAttribute("aria-valuenow", "50");
  // The before side is rendered in the next animation frame after the divider appears.
  await expect.poll(() => page.getByTestId("before-canvas").evaluate((c: HTMLCanvasElement) => [c.width, c.height])).toEqual(size);
  await expect.poll(() => screenGrey(page, 0.25)).toBeLessThan(140);
  expect(await screenGrey(page, 0.75)).toBeGreaterThan(200);

  // Drag the divider to 80 %: the point at 60 % now shows the before state.
  const box = (await canvas.boundingBox())!;
  const handle = (await divider.boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(divider).toHaveAttribute("aria-valuenow", "80");
  await expect.poll(() => screenGrey(page, 0.6)).toBeLessThan(140);
  expect(await screenGrey(page, 0.9)).toBeGreaterThan(200);
  // Dragging the divider did not pan the photo or create history steps.
  expect((await canvas.boundingBox())!.x).toBeCloseTo(box.x, 0);
  await expect(history.locator('[aria-current="step"]')).toContainText("Exposure");

  // Keyboard: arrow keys move the divider without switching photos.
  await divider.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(divider).toHaveAttribute("aria-valuenow", "78");

  // While the framing is dragged, the before side is hidden instead of being re-rendered every
  // frame; it comes back with the new framing once the drag is committed.
  const straighten = page.getByRole("slider", { name: /^Straighten/ });
  await straighten.scrollIntoViewIfNeeded();
  const sb = (await straighten.boundingBox())!;
  await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2);
  await page.mouse.down();
  await page.mouse.move(sb.x + sb.width * 0.6, sb.y + sb.height / 2, { steps: 4 });
  await expect(page.getByTestId("before-canvas")).toBeHidden();
  await page.mouse.up();
  await expect(history.locator('[aria-current="step"]')).toContainText("Straighten");
  await expect(page.getByTestId("before-canvas")).toBeVisible();
  await expect.poll(() => screenGrey(page, 0.5)).toBeLessThan(140);

  // An edit while split updates the after side only.
  await page.getByRole("slider", { name: /^Exposure/ }).focus();
  await page.keyboard.press("Home");
  await expect(history.locator('[aria-current="step"]')).toContainText("Exposure");
  await expect.poll(() => screenGrey(page, 0.9)).toBeLessThan(30);
  expect(await screenGrey(page, 0.5)).toBeGreaterThan(60);

  // The before toggle turns the split view off.
  await page.getByTestId("viewport").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("\\");
  await expect(divider).toHaveCount(0);
  await expect.poll(() => screenGrey(page, 0.9)).toBeGreaterThan(60);
});
