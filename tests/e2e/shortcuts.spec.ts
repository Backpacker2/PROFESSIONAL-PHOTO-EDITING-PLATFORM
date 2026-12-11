import { expect, test } from "@playwright/test";
import { importFiles, JPEG_A, openApp } from "./helpers";

test.beforeEach(async ({ page }) => {
  await openApp(page);
});

test("keyboard shortcuts can be reassigned, persist across reloads and be reset", async ({ page }) => {
  await importFiles(page, [JPEG_A]);
  const tile = page.getByTestId("photo-grid").locator("[data-photo-id]").first();
  await tile.click();

  await page.keyboard.press("?");
  const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  // K for Pick.
  await dialog.getByRole("button", { name: "Add shortcut for Pick" }).click();
  await page.keyboard.press("k");
  await expect(dialog.getByRole("status")).toHaveText("K added to “Pick”.");
  // P moves from Pick to Export.
  await dialog.getByRole("button", { name: "Add shortcut for Export the selection" }).click();
  await page.keyboard.press("p");
  await expect(dialog.getByRole("status")).toContainText("removed from “Pick”");
  await expect(dialog.locator('[data-command="flag.pick"]')).not.toContainText("P×");
  // Escape while recording cancels the recording, not the dialog.
  await dialog.getByRole("button", { name: "Add shortcut for Reject" }).click();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Done" }).click();

  await tile.click();
  await page.keyboard.press("k");
  await expect(tile.getByLabel("Picked")).toBeVisible();
  await page.keyboard.press("p");
  await expect(page.getByRole("dialog", { name: /^Export/ })).toBeVisible();
  await page.keyboard.press("Escape");

  // Stored in the browser.
  await page.reload();
  await expect(page.getByText("Opening catalog…")).toHaveCount(0, { timeout: 60_000 });
  await tile.click();
  await page.keyboard.press("u");
  await expect(tile.getByLabel("Picked")).toHaveCount(0);
  await page.keyboard.press("k");
  await expect(tile.getByLabel("Picked")).toBeVisible();

  // Reset all restores the defaults: P picks again, K does nothing.
  await page.keyboard.press("?");
  await page.getByRole("dialog", { name: "Keyboard shortcuts" }).getByRole("button", { name: "Reset all" }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("u");
  await page.keyboard.press("k");
  await expect(tile.getByLabel("Picked")).toHaveCount(0);
  await page.keyboard.press("p");
  await expect(tile.getByLabel("Picked")).toBeVisible();
});
