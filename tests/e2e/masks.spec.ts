import { expect, test } from "./fixtures";
import type { Page } from "@playwright/test";
import { importFiles, JPEG_A, openApp } from "./helpers";

/** Mean RGB of a 5×5 block of the develop canvas at a relative position (0..1). */
async function colorAt(page: Page, fx: number, fy: number): Promise<number> {
  return page.getByTestId("develop-canvas").evaluate(
    (canvas: HTMLCanvasElement, [x, y]) => {
      const c = document.createElement("canvas");
      c.width = canvas.width;
      c.height = canvas.height;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(canvas, 0, 0);
      const px = Math.round(x * (canvas.width - 5));
      const py = Math.round(y * (canvas.height - 5));
      const d = ctx.getImageData(px, py, 5, 5).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2];
      return sum / 25;
    },
    [fx, fy],
  );
}

/** Screen position of a relative point on the develop canvas. */
async function screenAt(page: Page, fx: number, fy: number): Promise<[number, number]> {
  const box = (await page.getByTestId("develop-canvas").boundingBox())!;
  return [box.x + fx * box.width, box.y + fy * box.height];
}

async function waitForRender(page: Page) {
  // Two animation frames: the edit is rendered in the next one.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

test.beforeEach(async ({ page }) => {
  await openApp(page);
});

test("radial and brush masks adjust only their area, can be moved, painted, undone and survive a reload", async ({ page }) => {
  await importFiles(page, [JPEG_A]);
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().dblclick();
  await expect(page.getByTestId("develop-canvas")).toBeVisible({ timeout: 60_000 });
  const section = page.getByTestId("masking-section");
  await section.getByRole("button", { name: /^Masking/ }).click();
  const history = page.getByTestId("history-list");

  const centreBefore = await colorAt(page, 0.5, 0.5);
  const cornerBefore = await colorAt(page, 0.03, 0.03);
  const leftBefore = await colorAt(page, 0.2, 0.5);

  // Radial mask (centred), +4 EV.
  await section.getByLabel("New mask type").selectOption({ label: "Radial gradient" });
  await section.getByTestId("add-mask").click();
  await expect(page.getByTestId("mask-overlay").getByRole("button", { name: "Move radial gradient" })).toBeVisible();
  await expect(section.getByLabel("Mask name")).toHaveValue("Mask 1");
  await section.getByText("Show the selected mask in red").click(); // measure without the overlay
  const exposure = section.getByTestId("mask-editor").getByRole("slider", { name: /^Exposure/ });
  await exposure.focus();
  await page.keyboard.press("End"); // +4 EV
  await expect(history.locator('[aria-current="step"]')).toContainText("Mask exposure");
  await waitForRender(page);
  expect(await colorAt(page, 0.5, 0.5)).toBeGreaterThan(centreBefore + 60);
  expect(Math.abs((await colorAt(page, 0.03, 0.03)) - cornerBefore)).toBeLessThan(3);

  // Drag the centre handle to the left: the effect moves with it.
  const handle = page.getByTestId("mask-overlay").getByRole("button", { name: "Move radial gradient" });
  const hb = (await handle.boundingBox())!;
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await page.mouse.down();
  const [tx, ty] = await screenAt(page, 0.2, 0.5);
  await page.mouse.move(tx, ty, { steps: 8 });
  await page.mouse.up();
  await expect(history.locator('[aria-current="step"]')).toContainText("move radial gradient");
  await waitForRender(page);
  expect(await colorAt(page, 0.2, 0.5)).toBeGreaterThan(leftBefore + 60);
  // The centre is outside the moved mask again.
  expect(Math.abs((await colorAt(page, 0.5, 0.5)) - centreBefore)).toBeLessThan(3);

  // Brush mask: paint a horizontal stroke near the bottom.
  const bottomBefore = await colorAt(page, 0.6, 0.85);
  const topBefore = await colorAt(page, 0.6, 0.15);
  await section.getByLabel("New mask type").selectOption({ label: "Brush" });
  await section.getByTestId("add-mask").click();
  // The editor switches to the new mask once it is stored.
  await expect(section.getByLabel("Mask name")).toHaveValue("Mask 2");
  await section.getByTestId("mask-editor").getByRole("slider", { name: /^Exposure/ }).focus();
  await page.keyboard.press("End"); // +4 EV
  await expect(history.locator('[aria-current="step"]')).toContainText("Mask exposure");
  const [x0, y0] = await screenAt(page, 0.4, 0.85);
  const [x1] = await screenAt(page, 0.8, 0.85);
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move(x1, y0, { steps: 12 });
  await page.mouse.up();
  await expect(history.locator('[aria-current="step"]')).toContainText("brush stroke");
  await expect(section.getByText("1 stroke", { exact: true })).toBeVisible();
  await waitForRender(page);
  expect(await colorAt(page, 0.6, 0.85)).toBeGreaterThan(bottomBefore + 60);
  expect(Math.abs((await colorAt(page, 0.6, 0.15)) - topBefore)).toBeLessThan(3);

  // Undo removes the stroke.
  await page.keyboard.press("Control+z");
  await expect(section.getByText("0 strokes", { exact: true })).toBeVisible();
  await waitForRender(page);
  expect(Math.abs((await colorAt(page, 0.6, 0.85)) - bottomBefore)).toBeLessThan(3);

  // Stored with the edit.
  await page.reload();
  await expect(page.getByText("Opening catalog…")).toHaveCount(0, { timeout: 60_000 });
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().dblclick();
  await expect(page.getByTestId("develop-canvas")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("masking-section").getByRole("list", { name: "Masks" }).getByRole("listitem")).toHaveCount(2);
});

test("the colour picker samples the photo, not the red mask overlay", async ({ page }) => {
  await importFiles(page, [JPEG_A]);
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().dblclick();
  await expect(page.getByTestId("develop-canvas")).toBeVisible({ timeout: 60_000 });
  const section = page.getByTestId("masking-section");
  await section.getByRole("button", { name: /^Masking/ }).click();
  const history = page.getByTestId("history-list");
  const swatch = section.getByRole("img", { name: "Sampled colour" });

  // A new colour range mask starts in picking mode; the overlay is on.
  await section.getByLabel("New mask type").selectOption({ label: "Colour range" });
  await section.getByTestId("add-mask").click();
  await expect(section.getByTestId("pick-colour")).toHaveText("Click the photo…");
  const [px, py] = await screenAt(page, 0.5, 0.5);
  await page.mouse.click(px, py);
  await expect(history.locator('[aria-current="step"]')).toContainText("pick colour");
  const first = await swatch.evaluate((el) => (el as HTMLElement).style.background);
  await waitForRender(page);

  // The picked colour is now fully selected, so the overlay is strongest there. Picking the same
  // point again must give the same colour.
  await section.getByTestId("pick-colour").click();
  await page.mouse.click(px, py);
  await expect(section.getByTestId("pick-colour")).toHaveText("Pick colour");
  await waitForRender(page);
  const second = await swatch.evaluate((el) => (el as HTMLElement).style.background);
  expect(second).toBe(first);
});
