import { expect, test } from "./fixtures";
import type { Page } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { importFiles, openApp } from "./helpers";

const W = 600;
const H = 400;
/** Blemish (dark disc, radius 8 px) on a smooth grey gradient, and a red pupil on skin tone. */
const BLEMISH = { x: 200, y: 260 };
const PUPIL = { x: 460, y: 110 };

/** Draws the test photo in the browser and writes it to a PNG file (lossless). */
async function makePhoto(page: Page): Promise<string> {
  const dataUrl = await page.evaluate(
    ([w, h, b, p]) => {
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const ctx = c.getContext("2d")!;
      const g = ctx.createLinearGradient(0, 0, w, 0);
      g.addColorStop(0, "rgb(90,90,90)");
      g.addColorStop(1, "rgb(170,170,170)");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "rgb(25,25,25)";
      ctx.beginPath();
      ctx.arc(b.x, b.y, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgb(205,160,140)";
      ctx.fillRect(p.x - 40, p.y - 30, 80, 60);
      ctx.fillStyle = "rgb(200,20,25)";
      ctx.beginPath();
      ctx.arc(p.x, p.y, 7, 0, Math.PI * 2);
      ctx.fill();
      return c.toDataURL("image/png");
    },
    [W, H, BLEMISH, PUPIL] as const,
  );
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "heal-")), "blemish.png");
  fs.writeFileSync(file, Buffer.from(dataUrl.split(",")[1], "base64"));
  return file;
}

/** Mean RGB of a 3×3 block of the develop canvas around photo pixel (x, y) (no crop: same layout). */
async function rgbAt(page: Page, x: number, y: number): Promise<[number, number, number]> {
  return page.getByTestId("develop-canvas").evaluate(
    (canvas: HTMLCanvasElement, [fx, fy]) => {
      const c = document.createElement("canvas");
      c.width = canvas.width;
      c.height = canvas.height;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(canvas, 0, 0);
      const px = Math.round(fx * canvas.width) - 1;
      const py = Math.round(fy * canvas.height) - 1;
      const d = ctx.getImageData(px, py, 3, 3).data;
      const sum = [0, 0, 0];
      for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) sum[k] += d[i + k] / 9;
      return sum as [number, number, number];
    },
    [x / W, y / H],
  );
}

async function screenAt(page: Page, x: number, y: number): Promise<[number, number]> {
  const box = (await page.getByTestId("develop-canvas").boundingBox())!;
  return [box.x + (x / W) * box.width, box.y + (y / H) * box.height];
}

async function waitForRender(page: Page) {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

test.beforeEach(async ({ page }) => {
  await openApp(page);
});

test("heal and red-eye spots repair the photo, can be moved, undone, deleted and survive a reload", async ({ page }) => {
  await importFiles(page, [await makePhoto(page)]);
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().dblclick();
  await expect(page.getByTestId("develop-canvas")).toBeVisible({ timeout: 60_000 });
  const section = page.getByTestId("healing-section");
  await section.getByRole("button", { name: /^Healing/ }).click();
  const history = page.getByTestId("history-list");
  const overlay = page.getByTestId("retouch-overlay");
  const grey = (rgb: number[]) => (rgb[0] + rgb[1] + rgb[2]) / 3;

  const blemish = grey(await rgbAt(page, BLEMISH.x, BLEMISH.y));
  const around = grey(await rgbAt(page, BLEMISH.x, BLEMISH.y - 25));
  expect(around - blemish).toBeGreaterThan(60);

  // Heal: one click on the blemish.
  await section.getByTestId("spot-tool").check();
  await page.mouse.click(...(await screenAt(page, BLEMISH.x, BLEMISH.y)));
  await expect(history.locator('[aria-current="step"]')).toContainText("Spot removal: add heal");
  await expect(section.getByTestId("spot-summary")).toContainText("1 spot on this photo");
  await waitForRender(page);
  expect(Math.abs(grey(await rgbAt(page, BLEMISH.x, BLEMISH.y)) - around)).toBeLessThan(8);

  // Move the spot away: the blemish is back.
  const spot = overlay.getByRole("button", { name: "Heal spot 1", exact: true });
  const sb = (await spot.boundingBox())!;
  await page.mouse.move(sb.x + sb.width / 2, sb.y + 2); // on the circle's outline
  await page.mouse.down();
  const [tx, ty] = await screenAt(page, BLEMISH.x, BLEMISH.y - 90);
  await page.mouse.move(tx, ty - sb.height / 2 + 2, { steps: 6 });
  await page.mouse.up();
  await expect(history.locator('[aria-current="step"]')).toContainText("Spot removal: move");
  await waitForRender(page);
  expect(Math.abs(grey(await rgbAt(page, BLEMISH.x, BLEMISH.y)) - blemish)).toBeLessThan(4);

  // Undo the move: healed again.
  await page.keyboard.press("Control+z");
  await expect(history.locator('[aria-current="step"]')).toContainText("Spot removal: add heal");
  await waitForRender(page);
  expect(Math.abs(grey(await rgbAt(page, BLEMISH.x, BLEMISH.y)) - around)).toBeLessThan(8);

  // Red eye: the pupil loses its red, the skin next to it stays.
  const pupil = await rgbAt(page, PUPIL.x, PUPIL.y);
  const skin = await rgbAt(page, PUPIL.x + 25, PUPIL.y);
  expect(pupil[0] - pupil[1]).toBeGreaterThan(120);
  await section.getByRole("radio", { name: "Red eye" }).click();
  await page.mouse.click(...(await screenAt(page, PUPIL.x, PUPIL.y)));
  await expect(history.locator('[aria-current="step"]')).toContainText("Spot removal: add red eye");
  await waitForRender(page);
  const fixed = await rgbAt(page, PUPIL.x, PUPIL.y);
  expect(fixed[0] - fixed[1]).toBeLessThan(20);
  expect(fixed[0]).toBeLessThan(pupil[0] / 2);
  const skinAfter = await rgbAt(page, PUPIL.x + 25, PUPIL.y);
  expect(Math.max(...skinAfter.map((v, i) => Math.abs(v - skin[i])))).toBeLessThan(3);

  // Delete removes the selected (red-eye) spot.
  await page.keyboard.press("Delete");
  await expect(section.getByTestId("spot-summary")).toContainText("1 spot on this photo");
  await expect(page.getByTestId("develop-canvas")).toBeVisible(); // the photo itself was not trashed
  await waitForRender(page);
  expect((await rgbAt(page, PUPIL.x, PUPIL.y))[0]).toBeGreaterThan(pupil[0] - 5);

  // Stored with the edit.
  await page.reload();
  await expect(page.getByText("Opening catalog…")).toHaveCount(0, { timeout: 60_000 });
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().dblclick();
  await expect(page.getByTestId("develop-canvas")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("healing-section").getByTestId("spot-summary")).toContainText("1 spot on this photo");
  await waitForRender(page);
  expect(Math.abs(grey(await rgbAt(page, BLEMISH.x, BLEMISH.y)) - around)).toBeLessThan(8);
});

/** Vertical stripes (12 px apart) with a dark blemish of radius 7 px at BLEMISH. */
async function makeStripedPhoto(page: Page): Promise<string> {
  const dataUrl = await page.evaluate(
    ([w, h, b]) => {
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const ctx = c.getContext("2d")!;
      for (let x = 0; x < w; x++) {
        const v = Math.round(110 + 60 * Math.sin((x * 2 * Math.PI) / 12));
        ctx.fillStyle = `rgb(${v},${v},${v})`;
        ctx.fillRect(x, 0, 1, h);
      }
      ctx.fillStyle = "rgb(20,20,20)";
      ctx.beginPath();
      ctx.arc(b.x, b.y, 7, 0, Math.PI * 2);
      ctx.fill();
      return c.toDataURL("image/png");
    },
    [W, H, BLEMISH] as const,
  );
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "remove-")), "stripes.png");
  fs.writeFileSync(file, Buffer.from(dataUrl.split(",")[1], "base64"));
  return file;
}

test("a remove spot fills the blemish by continuing the texture around it, with no source area", async ({ page }) => {
  // The fill is computed in a web worker, not while rendering.
  const workers: string[] = [];
  page.on("worker", (worker) => workers.push(worker.url()));
  await importFiles(page, [await makeStripedPhoto(page)]);
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().dblclick();
  await expect(page.getByTestId("develop-canvas")).toBeVisible({ timeout: 60_000 });
  const section = page.getByTestId("healing-section");
  await section.getByRole("button", { name: /^Healing/ }).click();
  const grey = (rgb: number[]) => (rgb[0] + rgb[1] + rgb[2]) / 3;
  // The stripes are vertical: the same column 30 px higher is what the blemish should look like.
  const columns = [-4, -2, 0, 2, 4];
  const wanted = await Promise.all(columns.map(async (dx) => grey(await rgbAt(page, BLEMISH.x + dx, BLEMISH.y - 30))));
  const error = async () => {
    let worst = 0;
    for (const [k, dx] of columns.entries()) worst = Math.max(worst, Math.abs(grey(await rgbAt(page, BLEMISH.x + dx, BLEMISH.y)) - wanted[k]));
    return worst;
  };
  expect(await error()).toBeGreaterThan(50);

  await section.getByRole("radio", { name: "Remove" }).click();
  await expect(section.getByTestId("spot-tool")).toBeChecked();
  const thumbnail = page.getByTestId("filmstrip").locator("img").first();
  await expect(thumbnail).toHaveAttribute("src", /.+/);
  const thumbnailBefore = await thumbnail.getAttribute("src");
  await page.mouse.click(...(await screenAt(page, BLEMISH.x, BLEMISH.y)));
  await expect(page.getByTestId("history-list").locator('[aria-current="step"]')).toContainText("Spot removal: add remove");
  await waitForRender(page);
  await expect.poll(error, { timeout: 20_000 }).toBeLessThan(12);
  await expect(page.getByTestId("fills-pending")).toHaveCount(0);
  // Bundled worker URLs carry no name; nothing else on this page starts a worker.
  expect(workers.length).toBeGreaterThan(0);

  // The catalog thumbnail is captured from a frame with the fill (not one rendered before it was ready).
  await expect(thumbnail).not.toHaveAttribute("src", thumbnailBefore ?? "", { timeout: 15_000 });
  await page.waitForTimeout(2500); // longer than the thumbnail save delay: no later capture replaces it
  const thumbnailError = await thumbnail.evaluate(async (img: HTMLImageElement, b) => {
    const bitmap = await createImageBitmap(await (await fetch(img.src)).blob());
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(bitmap, 0, 0);
    const k = bitmap.width / 600;
    const mean = (x: number, y: number) => {
      const d = ctx.getImageData(Math.round(x * k) - 4, Math.round(y * k) - 4, 9, 9).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += (d[i] + d[i + 1] + d[i + 2]) / 3;
      return sum / 81;
    };
    return Math.abs(mean(b.x, b.y) - mean(b.x, b.y - 30));
  }, BLEMISH);
  expect(thumbnailError).toBeLessThan(10);
  // No source circle, and no "New source" for this kind.
  const overlay = page.getByTestId("retouch-overlay");
  await expect(overlay.getByRole("button", { name: "Remove spot 1", exact: true })).toBeVisible();
  await expect(overlay.getByRole("button", { name: /^Source of/ })).toHaveCount(0);
  await expect(section.getByTestId("new-source")).toHaveCount(0);

  // The export fills it the same way (its fills are computed in a worker before rendering).
  const workersBeforeExport = workers.length;
  await page.keyboard.press("Control+Shift+E");
  const dialog = page.getByRole("dialog", { name: /^Export/ });
  await page.getByLabel("Format").selectOption("png");
  const download = page.waitForEvent("download");
  await dialog.getByTestId("start-export").click();
  const file = fs.readFileSync(await (await download).path());
  const exported = await page.evaluate(
    async ({ b64, b, columns }) => {
      const blob = new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: "image/png" });
      const bitmap = await createImageBitmap(blob);
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(bitmap, 0, 0);
      const grey = (x: number, y: number) => {
        const d = ctx.getImageData(x - 1, y - 1, 3, 3).data;
        let sum = 0;
        for (let i = 0; i < d.length; i += 4) sum += (d[i] + d[i + 1] + d[i + 2]) / 27;
        return sum;
      };
      return Math.max(...columns.map((dx) => Math.abs(grey(b.x + dx, b.y) - grey(b.x + dx, b.y - 30))));
    },
    { b64: file.toString("base64"), b: BLEMISH, columns },
  );
  expect(exported).toBeLessThan(12);
  expect(workers.length).toBeGreaterThan(workersBeforeExport);
});
