import path from "node:path";
import { expect, type Page } from "@playwright/test";

export const FIXTURES = path.resolve(__dirname, "../fixtures");
export const JPEG_A = path.join(FIXTURES, "images/gradient-a.jpg");
export const JPEG_B = path.join(FIXTURES, "images/gradient-b.jpg");
export const CR2 = path.join(FIXTURES, "raw/canon-5d-mark-ii.cr2");

/** Opens the app with an empty catalog (each Playwright test has a fresh browser context). */
export async function openApp(page: Page): Promise<void> {
  await page.goto("/");
  await expect(page.getByText("Opening catalog…")).toHaveCount(0, { timeout: 60_000 });
}

/** Imports files through the import dialog and closes the report. */
export async function importFiles(page: Page, files: string[], openButton = page.getByTestId("open-import")): Promise<void> {
  await openButton.click();
  await page.locator('input[type=file]:not([webkitdirectory])').setInputFiles(files);
  await page.getByRole("button", { name: `Import ${files.length} photo${files.length === 1 ? "" : "s"}` }).click();
  await expect(page.getByTestId("import-report")).toContainText(`${files.length} imported`, { timeout: 120_000 });
  await page.getByRole("button", { name: "Done" }).click();
}

/**
 * A 1200 × 800 test photo drawn in the browser, as PNG bytes: a 40 px checkerboard of light and
 * dark grey (linear 0.55 and 0.08) with sharp, antialiased edges. `cast` multiplies each channel
 * in linear light (a colour cast); `magnification` enlarges a channel's image about the centre
 * (lateral chromatic aberration).
 */
export async function checkerboardPng(
  page: Page,
  { cast = [1, 1, 1], magnification = [1, 1, 1] }: { cast?: number[]; magnification?: number[] } = {},
): Promise<Buffer> {
  const b64 = await page.evaluate(
    async ({ width, height, cast, magnification }) => {
      const encode = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
      const scene = (x: number, y: number) => ((Math.floor(x / 40) + Math.floor(y / 40)) % 2 === 0 ? 0.55 : 0.08);
      const cx = width / 2;
      const cy = height / 2;
      const data = new Uint8ClampedArray(width * height * 4);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4;
          for (let c = 0; c < 3; c++) {
            // 4 × 4 samples per pixel. A channel magnified by m shows the scene at (p − centre) / m.
            let sum = 0;
            for (let sy = 0; sy < 4; sy++) {
              for (let sx = 0; sx < 4; sx++) {
                sum += scene(cx + (x + (sx + 0.5) / 4 - cx) / magnification[c], cy + (y + (sy + 0.5) / 4 - cy) / magnification[c]);
              }
            }
            data[i + c] = Math.round(255 * encode((sum / 16) * cast[c]));
          }
          data[i + 3] = 255;
        }
      }
      const canvas = new OffscreenCanvas(width, height);
      canvas.getContext("2d")!.putImageData(new ImageData(data, width, height), 0, 0);
      const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
      let binary = "";
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(binary);
    },
    { width: 1200, height: 800, cast, magnification },
  );
  return Buffer.from(b64, "base64");
}
