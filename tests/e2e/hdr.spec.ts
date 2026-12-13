import { expect, test } from "./fixtures";
import type { Page } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { existsSync } from "node:fs";
import { CR2, importFiles, openApp } from "./helpers";

const W = 480;
const H = 320;

/**
 * Writes three 8-bit exposures (-2, 0, +2 EV) of one synthetic scene: brightness rising eight
 * stops from left to right, with a blocky texture. The +2 EV frame is shifted by (4, -3) px, as
 * in a hand-held bracket. Returns the file paths.
 */
async function makeBracket(page: Page): Promise<string[]> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hdr-"));
  const files: string[] = [];
  for (const [ev, dx, dy] of [
    [-2, 0, 0],
    [0, 0, 0],
    [2, 4, -3],
  ]) {
    const dataUrl = await page.evaluate(
      ([w, h, ev, dx, dy]) => {
        const c = document.createElement("canvas");
        c.width = w;
        c.height = h;
        const ctx = c.getContext("2d")!;
        const img = ctx.createImageData(w, h);
        const encode = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const sx = Math.min(w - 1, Math.max(0, x - dx));
            const sy = Math.min(h - 1, Math.max(0, y - dy));
            const hash = Math.sin(Math.floor(sx / 12) * 12.9898 + Math.floor(sy / 12) * 78.233) * 43758.5453;
            const texture = 2 ** ((hash - Math.floor(hash) - 0.5) * 1.5);
            const radiance = 2 ** ((sx / w) * 8 - 5) * texture;
            const v = Math.round(255 * encode(Math.min(1, radiance * 2 ** ev)));
            img.data.set([v, v, v, 255], (y * w + x) * 4);
          }
        }
        ctx.putImageData(img, 0, 0);
        return c.toDataURL("image/png");
      },
      [W, H, ev, dx, dy] as const,
    );
    const file = path.join(dir, `bracket_${ev < 0 ? "m" : "p"}${Math.abs(ev)}.png`);
    fs.writeFileSync(file, Buffer.from(dataUrl.split(",")[1], "base64"));
    files.push(file);
  }
  return files;
}

/** Mean 8-bit grey of a full-height column of the develop canvas at fraction fx of its width. */
async function columnGrey(page: Page, fx: number): Promise<number> {
  return page.getByTestId("develop-canvas").evaluate((canvas: HTMLCanvasElement, f) => {
    const c = document.createElement("canvas");
    c.width = canvas.width;
    c.height = canvas.height;
    const ctx = c.getContext("2d")!;
    ctx.drawImage(canvas, 0, 0);
    const d = ctx.getImageData(Math.round(f * canvas.width) - 2, 0, 5, canvas.height).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += d[i + 1];
    return sum / (d.length / 4);
  }, fx);
}

async function developAtMinusTwo(page: Page, tile: ReturnType<Page["locator"]>) {
  await tile.dblclick();
  await expect(page.getByTestId("develop-canvas")).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Edit Exposure value" }).click();
  await page.getByRole("textbox", { name: "Exposure value" }).fill("-2");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("history-list").locator('[aria-current="step"]')).toContainText("Exposure");
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

test.beforeEach(async ({ page }) => {
  await openApp(page);
});

test("merging a bracket to HDR recovers highlights that the middle exposure clipped", async ({ page }) => {
  await importFiles(page, await makeBracket(page));
  const grid = page.getByTestId("photo-grid");
  const tiles = grid.locator("[data-photo-id]");
  await expect(tiles).toHaveCount(3);

  await tiles.first().click();
  await page.keyboard.press("Control+a");
  await tiles.first().click({ button: "right" });
  await page.getByTestId("menu-hdr").click();
  const dialog = page.getByRole("dialog", { name: "Merge to HDR" });
  await expect(dialog).toContainText("3 exposures");
  await dialog.getByLabel("Deghost amount").selectOption("low");
  await dialog.getByTestId("hdr-merge").click();
  await expect(dialog).toHaveCount(0, { timeout: 120_000 });

  // The merged photo is added next to the originals and selected.
  await expect(tiles).toHaveCount(4);
  const merged = grid.locator('[data-photo-id][aria-selected="true"]');
  await expect(merged).toHaveCount(1);
  await expect(merged).toContainText("-HDR.tif");

  // Two columns that are both clipped white in the middle exposure (radiance about 1.5 and 2.9).
  await developAtMinusTwo(page, merged);
  const a = await columnGrey(page, 0.7);
  const b = await columnGrey(page, 0.82);
  expect(b - a).toBeGreaterThan(25); // gradation recovered from the darker exposure
  expect(b).toBeLessThan(250);

  // The middle exposure itself, darkened the same way, has nothing left there: both columns are equal.
  await page.keyboard.press("g");
  await developAtMinusTwo(page, grid.locator("[data-photo-id]", { hasText: "bracket_p0" }));
  expect(Math.abs((await columnGrey(page, 0.82)) - (await columnGrey(page, 0.7)))).toBeLessThan(4);
});

/** Mean 8-bit grey of each cell of a 16 × 16 grid over the develop canvas. */
async function greyGrid(page: Page): Promise<number[]> {
  return page.getByTestId("develop-canvas").evaluate((canvas: HTMLCanvasElement) => {
    const c = document.createElement("canvas");
    c.width = 16;
    c.height = 16;
    const ctx = c.getContext("2d")!;
    ctx.drawImage(canvas, 0, 0, 16, 16);
    const d = ctx.getImageData(0, 0, 16, 16).data;
    return Array.from({ length: 256 }, (_, i) => (d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 3);
  });
}

test.describe("RAW brackets", () => {
  test.skip(!existsSync(CR2), "run `npm run fixtures` to download the RAW samples");

  test("a merge of RAW files develops like the RAW file (Shift+H opens the merge)", async ({ page }) => {
    test.setTimeout(240_000);
    await importFiles(page, [CR2]);
    const grid = page.getByTestId("photo-grid");
    const tiles = grid.locator("[data-photo-id]");
    await tiles.first().click({ button: "right" });
    // A virtual copy shares the original: two identical "exposures".
    await page.getByTestId("menu-virtual-copy").click();
    await expect(tiles).toHaveCount(2);
    await page.keyboard.press("Control+a");
    await page.keyboard.press("Shift+H");
    const dialog = page.getByRole("dialog", { name: "Merge to HDR" });
    await expect(dialog).toContainText("2 exposures");
    await dialog.getByTestId("hdr-merge").click();
    await expect(dialog).toHaveCount(0, { timeout: 180_000 });
    await expect(tiles).toHaveCount(3);

    const merged = grid.locator('[data-photo-id][aria-selected="true"]');
    await merged.dblclick();
    await expect(page.getByTestId("develop-canvas")).toBeVisible({ timeout: 120_000 });
    await page.waitForTimeout(500);
    const mergedGrid = await greyGrid(page);
    // RAW defaults apply to the merge (a TIFF would start without capture sharpening).
    const detail = page.locator('[data-section="detail"]');
    await detail.getByRole("button", { name: /^Detail/ }).click();
    await expect(detail.getByRole("slider", { name: /^Amount/ }).first()).toHaveValue("40");

    await page.keyboard.press("g");
    await grid.locator("[data-photo-id]").filter({ hasNotText: "HDR" }).first().dblclick();
    await expect(page.getByTestId("develop-canvas")).toBeVisible({ timeout: 120_000 });
    await page.waitForTimeout(500);
    const rawGrid = await greyGrid(page);
    const diff = mergedGrid.reduce((sum, v, i) => sum + Math.abs(v - rawGrid[i]), 0) / mergedGrid.length;
    // Identical radiance and the same RAW rendering: the merge looks like the RAW (rendered as a
    // plain TIFF it differs by about 3.4 levels on average).
    expect(diff).toBeLessThan(2);
  });
});
