import { expect, test } from "./fixtures";
import type { Page } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { importFiles, openApp } from "./helpers";

/** A dark landscape with its horizon tilted by 3° (clockwise on screen), drawn in the browser. */
async function makeTiltedPhoto(page: Page): Promise<string> {
  const dataUrl = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 900;
    c.height = 600;
    const ctx = c.getContext("2d")!;
    ctx.translate(450, 300);
    ctx.rotate((3 * Math.PI) / 180);
    ctx.fillStyle = "rgb(55,75,110)"; // sky, underexposed
    ctx.fillRect(-800, -800, 1600, 800);
    ctx.fillStyle = "rgb(25,30,20)"; // ground
    ctx.fillRect(-800, 0, 1600, 800);
    return c.toDataURL("image/png");
  });
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "suggest-")), "tilted.png");
  fs.writeFileSync(file, Buffer.from(dataUrl.split(",")[1], "base64"));
  return file;
}

test("suggestions measure the photo; one can be applied and Auto enhance applies all corrections", async ({ page }) => {
  await openApp(page);
  await importFiles(page, [await makeTiltedPhoto(page)]);
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().dblclick();
  await expect(page.getByTestId("develop-canvas")).toBeVisible({ timeout: 60_000 });
  const section = page.getByTestId("suggestions-section");
  const history = page.getByTestId("history-list");

  const straighten = section.locator('[data-suggestion="straighten"]');
  await expect(straighten).toContainText(/Straighten by (2\.[6-9]|3\.[0-4])°/, { timeout: 30_000 });
  await expect(section.locator('[data-suggestion="tone"]')).toContainText("Underexposed");

  // One suggestion: its own history step, and it is gone once applied.
  await straighten.getByRole("button", { name: /^Apply/ }).click();
  await expect(history.locator('[aria-current="step"]')).toContainText("Straighten by");
  await expect(straighten).toHaveCount(0);
  await page.getByRole("button", { name: /^Crop & Straighten/ }).click();
  const angle = page.getByRole("slider", { name: /^Straighten/ });
  expect(Math.abs(Number(await angle.inputValue()))).toBeGreaterThan(2.5);

  // Undo brings it back.
  await page.getByTestId("viewport").click();
  await page.keyboard.press("Control+z");
  await expect(straighten).toHaveCount(1);
  await expect(angle).toHaveValue("0");

  // Auto enhance: every correction in one step; nothing left to correct.
  // A double click adds one step.
  await section.getByRole("button", { name: "Auto enhance" }).dblclick();
  await expect(history.locator('[aria-current="step"]')).toContainText("Auto enhance");
  await expect(history.getByText("Auto enhance")).toHaveCount(1);
  await expect(section).toContainText("Nothing to correct was measured.");
  await expect(section.getByRole("button", { name: "Auto enhance" })).toBeDisabled();
  expect(Math.abs(Number(await angle.inputValue()))).toBeGreaterThan(2.5);
  expect(Number(await page.getByRole("slider", { name: /^Exposure/ }).inputValue())).toBeGreaterThan(0.3);
});
