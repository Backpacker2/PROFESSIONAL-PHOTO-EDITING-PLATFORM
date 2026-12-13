import { expect, test } from "./fixtures";
import type { Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { FIXTURES, importFiles, JPEG_A, openApp } from "./helpers";

/**
 * AI masks with the real on-device models. Needs the test photo (`npm run fixtures`) and the
 * models in public/models (`npm run models`, also run before every build); skipped without them.
 */
const PORTRAIT = path.join(FIXTURES, "ai/portrait.jpg");
const MODELS = path.resolve(__dirname, "../../public/models");
const available =
  fs.existsSync(PORTRAIT) &&
  fs.existsSync(path.join(MODELS, "selfie_multiclass_256x256.tflite")) &&
  fs.existsSync(path.join(MODELS, "deeplab_v3.tflite"));

/** Positions in the portrait (820 × 1024): a cheek, the suit, curtains on both sides. */
const CHEEK = { x: 0.43, y: 0.225 };
const SUIT = { x: 0.68, y: 0.56 };
const CURTAIN_LEFT = { x: 0.22, y: 0.15 };
const CURTAIN_RIGHT = { x: 0.76, y: 0.2 };

/** Mean brightness (R+G+B) of a 7×7 block of the develop canvas at a relative position. */
async function brightness(page: Page, at: { x: number; y: number }): Promise<number> {
  return page.getByTestId("develop-canvas").evaluate(
    (canvas: HTMLCanvasElement, p) => {
      const c = document.createElement("canvas");
      c.width = canvas.width;
      c.height = canvas.height;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(canvas, 0, 0);
      const d = ctx.getImageData(Math.round(p.x * canvas.width) - 3, Math.round(p.y * canvas.height) - 3, 7, 7).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2];
      return sum / 49;
    },
    at,
  );
}

async function waitForRender(page: Page) {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

test("AI masks select people, face skin and background on the device, and export the same", async ({ page }) => {
  test.skip(!available, "AI test photo or models missing (npm run fixtures, npm run models)");
  test.setTimeout(240_000);
  await openApp(page);
  await importFiles(page, [PORTRAIT]);
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().dblclick();
  await expect(page.getByTestId("develop-canvas")).toBeVisible({ timeout: 60_000 });
  const section = page.getByTestId("masking-section");
  await section.getByRole("button", { name: /^Masking/ }).click();
  const history = page.getByTestId("history-list");
  await waitForRender(page);
  const before = {
    cheek: await brightness(page, CHEEK),
    suit: await brightness(page, SUIT),
    left: await brightness(page, CURTAIN_LEFT),
    right: await brightness(page, CURTAIN_RIGHT),
  };

  await section.getByLabel("New mask type").selectOption({ label: "AI selection" });
  await section.getByTestId("add-mask").click();
  await expect(section.getByLabel("Mask name")).toHaveValue("Mask 1");
  await section.getByText("Show the selected mask in red").click(); // measure without the overlay
  await section.getByLabel("AI selection").selectOption({ label: "People" });
  await expect(history.locator('[aria-current="step"]')).toContainText("AI selection");
  await section.getByTestId("mask-editor").getByRole("slider", { name: /^Exposure/ }).focus();
  await page.keyboard.press("End"); // +4 EV
  await expect(history.locator('[aria-current="step"]')).toContainText("Mask exposure");

  // Computed in the background; the mask is drawn once it is there ("Finding people…" meanwhile,
  // which can be too short to observe).
  const pending = page.getByTestId("ai-pending");
  await expect.poll(() => brightness(page, CHEEK), { timeout: 90_000 }).toBeGreaterThan(before.cheek + 80);
  await expect(pending).toHaveCount(0);
  const people = {
    cheek: await brightness(page, CHEEK),
    suit: await brightness(page, SUIT),
    left: await brightness(page, CURTAIN_LEFT),
    right: await brightness(page, CURTAIN_RIGHT),
  };
  expect(people.cheek).toBeGreaterThan(before.cheek + 80);
  expect(people.suit).toBeGreaterThan(before.suit + 40);
  expect(Math.abs(people.left - before.left)).toBeLessThan(6);
  expect(Math.abs(people.right - before.right)).toBeLessThan(6);

  // Face skin: the cheek, not the suit (the same model, so nothing new to compute).
  await section.getByLabel("AI selection").selectOption({ label: "Face skin" });
  await expect.poll(async () => Math.abs((await brightness(page, SUIT)) - before.suit), { timeout: 90_000 }).toBeLessThan(6);
  await expect(pending).toHaveCount(0);
  expect(await brightness(page, CHEEK)).toBeGreaterThan(before.cheek + 80);

  // Background: the other model.
  await section.getByLabel("AI selection").selectOption({ label: "Background" });
  await expect.poll(() => brightness(page, CURTAIN_LEFT), { timeout: 90_000 }).toBeGreaterThan(before.left + 60);
  await expect(pending).toHaveCount(0);
  await waitForRender(page);
  const background = {
    cheek: await brightness(page, CHEEK),
    left: await brightness(page, CURTAIN_LEFT),
    right: await brightness(page, CURTAIN_RIGHT),
  };
  expect(Math.abs(background.cheek - before.cheek)).toBeLessThan(6);
  expect(background.left).toBeGreaterThan(before.left + 60);
  expect(background.right).toBeGreaterThan(before.right + 60);

  // After a reload nothing is cached: exporting from the library computes the mask itself, from
  // the same decode, so it matches what Develop showed.
  await page.reload();
  await expect(page.getByText("Opening catalog…")).toHaveCount(0, { timeout: 60_000 });
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().click();
  await page.keyboard.press("Control+Shift+E");
  const dialog = page.getByRole("dialog", { name: /^Export/ });
  await page.getByLabel("Format").selectOption("png");
  const download = page.waitForEvent("download");
  await dialog.getByTestId("start-export").click();
  const file = fs.readFileSync(await (await download).path());
  const exported = await page.evaluate(
    async ({ b64, points }) => {
      const blob = new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: "image/png" });
      const bitmap = await createImageBitmap(blob);
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(bitmap, 0, 0);
      return points.map((p) => {
        const d = ctx.getImageData(Math.round(p.x * bitmap.width) - 3, Math.round(p.y * bitmap.height) - 3, 7, 7).data;
        let sum = 0;
        for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2];
        return sum / 49;
      });
    },
    { b64: file.toString("base64"), points: [CHEEK, CURTAIN_LEFT, CURTAIN_RIGHT] },
  );
  expect(Math.abs(exported[0] - background.cheek)).toBeLessThan(12);
  expect(Math.abs(exported[1] - background.left)).toBeLessThan(12);
  expect(Math.abs(exported[2] - background.right)).toBeLessThan(12);
});

test("without the models an AI selection says why and leaves the photo as it is", async ({ page }) => {
  await page.context().route("**/models/**", (route) => route.fulfill({ status: 404, body: "" }));
  await openApp(page);
  await importFiles(page, [JPEG_A]);
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().dblclick();
  await expect(page.getByTestId("develop-canvas")).toBeVisible({ timeout: 60_000 });
  const section = page.getByTestId("masking-section");
  await section.getByRole("button", { name: /^Masking/ }).click();
  await waitForRender(page);
  const centre = await brightness(page, { x: 0.5, y: 0.5 });
  await section.getByLabel("New mask type").selectOption({ label: "AI selection" });
  await section.getByTestId("add-mask").click();
  await expect(section.getByLabel("Mask name")).toHaveValue("Mask 1");
  await section.getByText("Show the selected mask in red").click();
  await section.getByTestId("mask-editor").getByRole("slider", { name: /^Exposure/ }).focus();
  await page.keyboard.press("End");
  await expect(page.getByTestId("ai-pending")).toContainText("AI mask unavailable", { timeout: 60_000 });
  await expect(page.getByTestId("ai-pending")).toContainText("not available on this server");
  await waitForRender(page);
  expect(Math.abs((await brightness(page, { x: 0.5, y: 0.5 })) - centre)).toBeLessThan(3);
});
