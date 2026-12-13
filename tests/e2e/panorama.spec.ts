import { expect, test } from "./fixtures";
import type { Page } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { importFiles, openApp } from "./helpers";

const W = 480;
const H = 320;
const F = 400; // focal length of the synthetic camera, in pixels (about 62° across)

/**
 * Writes 8-bit frames of a synthetic scene around the camera (random blocks of 0.02 rad) as the
 * camera turns: one per entry of `shots`, [yaw in degrees, scene seed]. A different seed is a
 * different scene, which overlaps nothing. Returns the file paths.
 */
async function makeFrames(page: Page, shots: Array<[string, number, number]>): Promise<string[]> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pano-"));
  const files: string[] = [];
  for (const [name, yawDeg, seed] of shots) {
    const dataUrl = await page.evaluate(
      ([w, h, f, yawDeg, seed]) => {
        const c = document.createElement("canvas");
        c.width = w;
        c.height = h;
        const ctx = c.getContext("2d")!;
        const img = ctx.createImageData(w, h);
        const encode = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
        const hash = (a: number, b: number) => {
          const v = Math.sin(a * 12.9898 + b * 78.233 + seed * 37.719) * 43758.5453;
          return v - Math.floor(v);
        };
        const yaw = (yawDeg * Math.PI) / 180;
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const X = x + 0.5 - w / 2;
            const Y = y + 0.5 - h / 2;
            const wx = X * Math.cos(yaw) + f * Math.sin(yaw);
            const wz = -X * Math.sin(yaw) + f * Math.cos(yaw);
            const theta = Math.atan2(wx, wz);
            const phi = Math.atan2(Y, Math.hypot(wx, wz));
            const v = Math.round(255 * encode(0.05 + 0.6 * hash(Math.floor(theta / 0.02), Math.floor(phi / 0.02))));
            img.data.set([v, v, v, 255], (y * w + x) * 4);
          }
        }
        ctx.putImageData(img, 0, 0);
        return c.toDataURL("image/png");
      },
      [W, H, F, yawDeg, seed] as const,
    );
    const file = path.join(dir, `${name}.png`);
    fs.writeFileSync(file, Buffer.from(dataUrl.split(",")[1], "base64"));
    files.push(file);
  }
  return files;
}

/** Aspect ratio of the develop canvas and the mean 8-bit grey of its darkest corner (16 px square). */
async function canvasShape(page: Page): Promise<{ aspect: number; darkestCorner: number }> {
  return page.getByTestId("develop-canvas").evaluate((canvas: HTMLCanvasElement) => {
    const c = document.createElement("canvas");
    c.width = canvas.width;
    c.height = canvas.height;
    const ctx = c.getContext("2d")!;
    ctx.drawImage(canvas, 0, 0);
    const s = 16;
    const corners = [
      [0, 0],
      [canvas.width - s, 0],
      [0, canvas.height - s],
      [canvas.width - s, canvas.height - s],
    ].map(([x, y]) => {
      const d = ctx.getImageData(x, y, s, s).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += d[i + 1];
      return sum / (s * s);
    });
    return { aspect: canvas.width / canvas.height, darkestCorner: Math.min(...corners) };
  });
}

test.beforeEach(async ({ page }) => {
  await openApp(page);
});

test("merging overlapping frames to a panorama makes one wide photo, without empty edges (Shift+M)", async ({ page }) => {
  test.setTimeout(180_000);
  const files = await makeFrames(page, [
    ["pano_left", -25, 0],
    ["pano_middle", 0, 0],
    ["pano_right", 25, 0],
    ["unrelated", 0, 7],
  ]);
  await importFiles(page, files);
  const grid = page.getByTestId("photo-grid");
  const tiles = grid.locator("[data-photo-id]");
  await expect(tiles).toHaveCount(4);

  await tiles.first().click();
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Shift+M");
  const dialog = page.getByRole("dialog", { name: "Merge to panorama" });
  await expect(dialog).toContainText("4 photos");
  await expect(dialog.getByLabel("Projection")).toHaveValue("cylindrical");
  await dialog.getByTestId("panorama-merge").click();

  // The frame of another scene is left out, and the dialog says so.
  await expect(page.getByTestId("panorama-left-out")).toContainText("unrelated.png", { timeout: 120_000 });
  await page.getByTestId("panorama-done").click();

  await expect(tiles).toHaveCount(5);
  const merged = grid.locator('[data-photo-id][aria-selected="true"]');
  await expect(merged).toHaveCount(1);
  await expect(merged).toContainText("-Pano.tif");

  await merged.dblclick();
  await expect(page.getByTestId("develop-canvas")).toBeVisible({ timeout: 60_000 });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const { aspect, darkestCorner } = await canvasShape(page);
  // About 112° across at 400 px a radian and, cropped, about 270 px high: one frame is 1.5 wide.
  expect(aspect).toBeGreaterThan(2.5);
  expect(aspect).toBeLessThan(3.2);
  // Auto crop leaves only scene (darkest 0.05 linear ≈ 63 in sRGB): no black corners.
  expect(darkestCorner).toBeGreaterThan(40);
});

test("the context menu opens the panorama merge, and a single photo cannot be merged", async ({ page }) => {
  await importFiles(page, await makeFrames(page, [["single", 0, 0]]));
  const tile = page.getByTestId("photo-grid").locator("[data-photo-id]").first();
  await tile.click({ button: "right" });
  await page.getByTestId("menu-panorama").click();
  const dialog = page.getByRole("dialog", { name: "Merge to panorama" });
  await expect(dialog).toContainText("Select 2 to 12 overlapping photos");
  await expect(dialog.getByTestId("panorama-merge")).toBeDisabled();
});
