import { expect, test, type Page } from "@playwright/test";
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
