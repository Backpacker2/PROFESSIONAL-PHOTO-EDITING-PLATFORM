import { expect, test } from "./fixtures";
import type { Locator, Page } from "@playwright/test";
import { importFiles, JPEG_A, openApp } from "./helpers";

/** The size of the frame on screen, from the viewport's footer ("1200×800 preview"). */
async function previewSize(page: Page): Promise<[number, number]> {
  const text = (await page.getByText(/\d+×\d+ preview/).textContent()) ?? "";
  const [, w, h] = /(\d+)×(\d+) preview/.exec(text)!;
  return [Number(w), Number(h)];
}

/** Drags from the centre of `from` by (dx, dy) screen pixels, in steps like a real pointer. */
async function dragBy(page: Page, from: Locator, dx: number, dy: number): Promise<void> {
  const box = (await from.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 4 });
  await page.mouse.move(x + dx, y + dy, { steps: 4 });
  await page.mouse.up();
}

const value = async (page: Page, name: string) => Number(await page.getByRole("slider", { name: new RegExp(`^${name}`) }).inputValue());

test.beforeEach(async ({ page }) => {
  await openApp(page);
  await importFiles(page, [JPEG_A]);
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().dblclick();
  await expect(page.getByTestId("develop-canvas")).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: /^Crop & Straighten/ }).click();
});

test("the crop is dragged on the photo by its sides and moved as a whole; each drag is one history step", async ({ page }) => {
  const history = page.getByTestId("history-list");
  const [fullW, fullH] = await previewSize(page);
  expect(fullW / fullH).toBeCloseTo(1.5, 2);

  // Free aspect: a side moves only itself.
  await page.getByLabel("Crop aspect").selectOption("free");
  await page.keyboard.press("r");
  const overlay = page.getByTestId("crop-overlay");
  await expect(overlay).toBeVisible();
  await expect(page.getByTestId("crop-tool")).toHaveAttribute("aria-pressed", "true");
  const canvas = (await page.getByTestId("develop-canvas").boundingBox())!;

  // The right side, a quarter of the photo to the left.
  await dragBy(page, overlay.getByRole("button", { name: "Crop right edge" }), -canvas.width / 4, 0);
  await expect(history.locator('[aria-current="step"]')).toHaveText(/Crop/);
  await expect.poll(() => value(page, "Right")).toBeCloseTo(0.75, 2);
  await expect.poll(() => value(page, "Left")).toBe(0);
  // While cropping, the whole photo stays on screen.
  expect(await previewSize(page)).toEqual([fullW, fullH]);

  // Moving the box keeps its size; it cannot leave the photo.
  await dragBy(page, page.getByTestId("crop-box"), canvas.width / 10, 0);
  await expect.poll(() => value(page, "Left")).toBeCloseTo(0.1, 2);
  await expect.poll(() => value(page, "Right")).toBeCloseTo(0.85, 2);
  await dragBy(page, page.getByTestId("crop-box"), canvas.width / 2, 0);
  await expect.poll(() => value(page, "Right")).toBe(1);
  await expect.poll(() => value(page, "Left")).toBeCloseTo(0.25, 2);
  await expect(history.getByText("Crop", { exact: true })).toHaveCount(3);

  // The top-left corner, down and to the right: both of its sides follow.
  await dragBy(page, overlay.getByRole("button", { name: "Crop top-left corner" }), canvas.width / 20, canvas.height / 4);
  await expect.poll(() => value(page, "Left")).toBeCloseTo(0.3, 2);
  await expect.poll(() => value(page, "Top")).toBeCloseTo(0.25, 2);
  await expect.poll(() => value(page, "Bottom")).toBe(1);
  // Far out to the left and a little up: the left side stops at the photo's edge, the top side
  // still follows the pointer.
  await dragBy(page, overlay.getByRole("button", { name: "Crop top-left corner" }), -canvas.width, -canvas.height / 8);
  await expect.poll(() => value(page, "Left")).toBe(0);
  await expect.poll(() => value(page, "Top")).toBeCloseTo(0.125, 2);

  // Enter finishes: the frame is the crop now.
  await page.keyboard.press("Enter");
  await expect(overlay).toHaveCount(0);
  await expect(page.getByTestId("crop-tool")).toHaveAttribute("aria-pressed", "false");
  // Waits on the height: the crop is full width, so the width alone cannot tell the frames apart.
  await expect.poll(async () => (await previewSize(page))[1] / fullH).toBeCloseTo(0.875, 2);
  expect((await previewSize(page))[0] / fullW).toBeCloseTo(1, 2);

  // Undo goes back one drag.
  await page.keyboard.press("Control+z");
  await expect.poll(() => value(page, "Top")).toBeCloseTo(0.25, 2);
  await expect.poll(() => value(page, "Left")).toBeCloseTo(0.3, 2);
});

test("a locked aspect ratio holds while dragging, and the crop stops at the photo's edge", async ({ page }) => {
  await page.getByLabel("Crop aspect").selectOption("1:1");
  await page.getByTestId("crop-tool").click();
  const overlay = page.getByTestId("crop-overlay");
  const canvas = (await page.getByTestId("develop-canvas").boundingBox())!;

  // Smaller from the bottom-right corner, then a side handle far past the edge of the photo.
  await dragBy(page, overlay.getByRole("button", { name: "Crop bottom-right corner" }), -canvas.width / 5, -canvas.height / 5);
  // Down a little, so that growing the height around the centre has room at the top.
  await dragBy(page, page.getByTestId("crop-box"), 0, canvas.height / 10);
  await dragBy(page, overlay.getByRole("button", { name: "Crop left edge" }), -canvas.width, 0);
  await expect(page.getByTestId("history-list").getByText("Crop", { exact: true })).toHaveCount(3);
  const left = await value(page, "Left");
  const top = await value(page, "Top");
  const bottom = await value(page, "Bottom");
  // A side handle grows the other side around the centre; here the top edge stops it.
  expect(Math.min(left, top)).toBeCloseTo(0, 2);
  expect(bottom).toBeLessThanOrEqual(1);

  // Double-click inside the box finishes; the frame is square in pixels.
  await page.getByTestId("crop-box").dblclick();
  await expect(overlay).toHaveCount(0);
  await expect.poll(async () => {
    const [w, h] = await previewSize(page);
    return Math.abs(w - h);
  }).toBeLessThanOrEqual(1);
  // The thumbnail is made from the cropped frame, not from the whole photo shown while cropping.
  const thumb = page.getByTestId("filmstrip").locator("img").first();
  await expect
    .poll(() => thumb.evaluate((img: HTMLImageElement) => (img.naturalHeight ? img.naturalWidth / img.naturalHeight : 0)), { timeout: 15_000 })
    .toBeCloseTo(1, 1);
});

test("a straightened crop is dragged in its own rotated frame and keeps its corners on the photo", async ({ page }) => {
  const straighten = page.getByRole("slider", { name: /^Straighten/ });
  await straighten.focus();
  for (let i = 0; i < 50; i++) await page.keyboard.press("ArrowRight"); // +5°
  await expect(page.getByRole("button", { name: "Edit Straighten value" })).toHaveText("+5.0°");
  // Straightening shrinks the full frame just enough to show no empty corners: for a 3:2 photo
  // at 5° that is 88.7 % of each side, centred (the closed form of straightCrop).
  await expect.poll(() => value(page, "Left")).toBeCloseTo(0.056, 2);
  expect(await value(page, "Top")).toBeCloseTo(0.056, 2);
  expect(await value(page, "Right")).toBeCloseTo(0.944, 2);
  // Past the angle and back, one keyboard step at a time: the crop grows back with the angle.
  for (let i = 0; i < 30; i++) await page.keyboard.press("ArrowRight"); // +8°
  await expect(page.getByRole("button", { name: "Edit Straighten value" })).toHaveText("+8.0°");
  await expect.poll(() => value(page, "Left")).toBeGreaterThan(0.075);
  for (let i = 0; i < 30; i++) await page.keyboard.press("ArrowLeft"); // +5°
  await expect(page.getByRole("button", { name: "Edit Straighten value" })).toHaveText("+5.0°");
  await expect.poll(() => value(page, "Left")).toBeCloseTo(0.056, 2);
  expect(await value(page, "Right")).toBeCloseTo(0.944, 2);
  await page.getByLabel("Crop aspect").selectOption("4:5");
  // A new aspect at 5° is fitted the same way: a full-height 4:5 would show empty corners.
  await expect.poll(() => value(page, "Top")).toBeGreaterThan(0.02);
  await page.getByTestId("crop-tool").click();
  const overlay = page.getByTestId("crop-overlay");
  const canvas = (await page.getByTestId("develop-canvas").boundingBox())!;
  const before = { left: await value(page, "Left"), right: await value(page, "Right"), bottom: await value(page, "Bottom") };

  // In, from the bottom-right corner: the box gets smaller, its top-left corner stays.
  const corner = overlay.getByRole("button", { name: "Crop bottom-right corner" });
  await dragBy(page, corner, -canvas.width / 8, -canvas.height / 8);
  await expect.poll(() => value(page, "Right")).toBeLessThan(before.right - 0.03);
  expect(await value(page, "Bottom")).toBeLessThan(before.bottom - 0.03);

  // Out again, far past the photo: the box grows back only until a corner meets the edge.
  await dragBy(page, corner, canvas.width, canvas.height);
  await expect(page.getByTestId("history-list").getByText("Crop", { exact: true })).toHaveCount(2);
  expect(await value(page, "Right")).toBeLessThanOrEqual(before.right + 0.002);
  expect(await value(page, "Bottom")).toBeLessThanOrEqual(before.bottom + 0.002);
});
