import { readFileSync } from "node:fs";
import exifr from "exifr";
import { expect, test } from "./fixtures";
import { FIXTURES, importFiles, JPEG_A, JPEG_B, openApp } from "./helpers";

/**
 * Import options: folder and file name templates, an album, a develop preset and metadata
 * (artist, copyright, keywords) are applied to the imported photos; duplicates are skipped.
 */

test("import options file, name, edit and describe the imported photos; a second import skips the duplicate", async ({ page }) => {
  await openApp(page);
  const tiles = page.getByTestId("photo-grid").locator("[data-photo-id]");

  // Something to choose in the import dialog: an album and a develop preset.
  await importFiles(page, [JPEG_B]);
  // An empty album: the name is given, adding a selected photo is declined.
  const answer = (d: import("@playwright/test").Dialog) => void (d.type() === "prompt" ? d.accept("Trip") : d.dismiss());
  page.on("dialog", answer);
  await page.getByRole("complementary").first().getByRole("button", { name: "New album" }).click();
  await expect(page.getByRole("complementary").first().getByRole("button", { name: "Trip 0", exact: true })).toBeVisible();
  page.off("dialog", answer);
  await tiles.first().dblclick();
  await expect(page.getByTestId("develop-canvas")).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Import presets" }).click();
  await page.getByTestId("preset-file-input").setInputFiles([`${FIXTURES}/presets/lightroom-classic-warm-film.xmp`]);
  await page.getByTestId("save-presets").click();
  await page.getByTestId("module-library").click();

  await page.getByTestId("open-import").click();
  const dialog = page.getByRole("dialog");
  await page.locator("input[type=file]:not([webkitdirectory])").setInputFiles([JPEG_A]);
  await dialog.getByLabel("Folder").fill("Shoots/{camera}");
  await dialog.getByLabel("Rename files").fill("{camera}-{seq:2}.{ext}");
  await dialog.getByLabel("Add to album").selectOption({ label: "Trip" });
  await dialog.getByLabel("Apply develop preset").selectOption({ label: "Warm Film 01" });
  await dialog.getByLabel("Artist").fill("Sam Example");
  await dialog.getByLabel("Copyright").fill("© 2026 Sam Example");
  await dialog.getByLabel("Keywords").fill("beach, summer ,");
  await dialog.getByRole("button", { name: "Import 1 photo" }).click();
  await expect(page.getByTestId("import-report")).toContainText("1 imported", { timeout: 60_000 });
  await page.getByRole("button", { name: "Done" }).click();

  // The new photo: renamed, in its folder, with the metadata.
  await page.getByRole("complementary").first().getByRole("button", { name: /^All Photos/ }).click();
  await expect(tiles).toHaveCount(2);
  const imported = tiles.filter({ has: page.locator('img[alt="Model A-01.jpg"]') });
  await imported.click();
  const info = page.getByTestId("info-panel");
  const metadata = info.getByRole("button", { name: "Metadata" });
  if ((await metadata.getAttribute("aria-expanded")) === "false") await metadata.click();
  await expect(info).toContainText("Model A-01.jpg");
  await expect(info).toContainText("Shoots/Model A");
  await expect(info).toContainText("Sam Example");
  await expect(info).toContainText("© 2026 Sam Example");
  await expect(info.getByPlaceholder("Comma separated")).toHaveValue("beach, summer");
  // It is edited with the preset …
  await expect(imported.getByLabel("Edited")).toBeVisible();
  // … in the album and in its folder.
  const sources = page.getByRole("complementary").first();
  await expect(sources.getByRole("button", { name: "Trip 1", exact: true })).toBeVisible();
  await expect(sources.getByRole("button", { name: /^Model A\s*1$/ })).toBeVisible();

  // The edit is the preset's.
  await imported.dblclick();
  await expect(page.getByTestId("develop-canvas")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("button", { name: "Edit Exposure value" })).toHaveText("+0.35");

  // Artist, copyright and keywords go out with an export.
  await page.keyboard.press("Control+Shift+E");
  const exportDialog = page.getByRole("dialog", { name: /^Export/ });
  await exportDialog.getByLabel("Format").selectOption("jpeg");
  await exportDialog.getByLabel("Metadata").selectOption("all");
  const download = page.waitForEvent("download");
  await exportDialog.getByTestId("start-export").click();
  const file = readFileSync(await (await download).path());
  const meta = await exifr.parse(file, { xmp: true, iptc: true });
  expect(meta.Artist).toBe("Sam Example");
  expect(meta.Copyright).toBe("© 2026 Sam Example");
  expect([meta.subject].flat()).toEqual(["beach", "summer"]);

  // Importing the same file again: it is reported as a duplicate and not added.
  await page.getByTestId("module-library").click();
  await page.getByTestId("open-import").click();
  await page.locator("input[type=file]:not([webkitdirectory])").setInputFiles([JPEG_A]);
  await expect(dialog.getByLabel("Skip photos already in the catalog")).toBeChecked();
  await dialog.getByRole("button", { name: "Import 1 photo" }).click();
  const report = page.getByTestId("import-report");
  await expect(report).toContainText("0 imported, 1 duplicates skipped", { timeout: 60_000 });
  await expect(report).toContainText("gradient-a.jpg");
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByRole("complementary").first().getByRole("button", { name: /^All Photos/ }).click();
  await expect(tiles).toHaveCount(2);
});
