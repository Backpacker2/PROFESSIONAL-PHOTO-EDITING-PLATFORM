import { readFileSync } from "node:fs";
import exifr from "exifr";
import { expect, test } from "./fixtures";
import type { Page } from "@playwright/test";
import { FIXTURES, importFiles, JPEG_A, JPEG_B, openApp } from "./helpers";

/**
 * Import options: folder and file name templates, an album, a develop preset and metadata
 * (artist, copyright, keywords) are applied to the imported photos; duplicates are skipped. The
 * options can be saved as import presets, and the next import starts from the last options.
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
  // These options are saved as an import preset.
  await expect(dialog.getByLabel("Import preset")).toHaveValue("");
  page.once("dialog", (d) => {
    expect(d.message()).toBe("Import preset name");
    void d.accept("Beach shoot");
  });
  await dialog.getByRole("button", { name: "Save as preset" }).click();
  await expect(dialog.getByLabel("Import preset").locator("option:checked")).toHaveText("Beach shoot");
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

  // The next import, after a reload, starts from the last import's options.
  await page.reload();
  await page.getByTestId("open-import").click();
  await expect(dialog.getByLabel("Folder")).toHaveValue("Shoots/{camera}");
  await expect(dialog.getByLabel("Rename files")).toHaveValue("{camera}-{seq:2}.{ext}");
  await expect(dialog.getByLabel("Add to album").locator("option:checked")).toHaveText("Trip");
  await expect(dialog.getByLabel("Apply develop preset").locator("option:checked")).toHaveText("Warm Film 01");
  await expect(dialog.getByLabel("Keywords")).toHaveValue("beach, summer ,");
  // Changing an option leaves the preset ("Custom"); choosing the preset brings its options back.
  await dialog.getByLabel("Folder").fill("Elsewhere");
  await dialog.getByLabel("Artist").fill("Someone else");
  await expect(dialog.getByLabel("Import preset").locator("option:checked")).toHaveText("Custom");
  await dialog.getByLabel("Import preset").selectOption({ label: "Beach shoot" });
  await expect(dialog.getByLabel("Folder")).toHaveValue("Shoots/{camera}");
  await expect(dialog.getByLabel("Artist")).toHaveValue("Sam Example");

  // Importing the same file again: it is reported as a duplicate and not added.
  await page.locator("input[type=file]:not([webkitdirectory])").setInputFiles([JPEG_A]);
  await expect(dialog.getByLabel("Skip photos already in the catalog")).toBeChecked();
  await dialog.getByRole("button", { name: "Import 1 photo" }).click();
  const report = page.getByTestId("import-report");
  await expect(report).toContainText("0 imported, 1 duplicates skipped", { timeout: 60_000 });
  await expect(report).toContainText("gradient-a.jpg");
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByRole("complementary").first().getByRole("button", { name: /^All Photos/ }).click();
  await expect(tiles).toHaveCount(2);

  // Deleting the import preset. While the dialog is open, a sync in another tab stores a preset
  // saved by a newer app version (with an option this version does not know): the delete keeps
  // it, unchanged, instead of writing back the list the dialog read when it opened.
  await page.getByTestId("open-import").click();
  await dialog.getByLabel("Import preset").selectOption({ label: "Beach shoot" });
  const future = { id: "future", name: "Future", settings: { folder: "Future/{date:YYYY}", skipDuplicates: true, watermark: "corner" } };
  await importPresetsStored(page, (stored) => [...stored, future]);
  page.once("dialog", (d) => {
    expect(d.message()).toBe('Delete import preset "Beach shoot"?');
    void d.accept();
  });
  await dialog.getByRole("button", { name: "Delete preset" }).click();
  await expect(dialog.getByLabel("Import preset").locator("option")).toHaveText(["Custom", "Future"]);
  expect(await importPresetsStored(page)).toEqual([future]);
  // Deleting that one too.
  await dialog.getByLabel("Import preset").selectOption({ label: "Future" });
  page.once("dialog", (d) => void d.accept());
  await dialog.getByRole("button", { name: "Delete preset" }).click();
  await expect(dialog.getByLabel("Import preset").locator("option")).toHaveText(["None saved"]);
  await page.reload();
  await page.getByTestId("open-import").click();
  await expect(dialog.getByLabel("Import preset").locator("option")).toHaveText(["None saved"]);
});

/** Reads the stored import presets, after replacing them with `change(stored)` when given (as a sync would). */
async function importPresetsStored(page: Page, change?: (stored: unknown[]) => unknown[]): Promise<unknown[]> {
  const stored = await page.evaluate(async () => {
    const db: IDBDatabase = await new Promise((resolve, reject) => {
      const request = indexedDB.open("photo-editing-platform");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const record = await new Promise<{ value?: unknown } | undefined>((resolve, reject) => {
      const request = db.transaction("kv").objectStore("kv").get("import.presets");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    db.close();
    return Array.isArray(record?.value) ? (record.value as unknown[]) : [];
  });
  if (!change) return stored;
  const next = change(stored);
  await page.evaluate(async (value) => {
    const db: IDBDatabase = await new Promise((resolve, reject) => {
      const request = indexedDB.open("photo-editing-platform");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("kv", "readwrite");
      tx.objectStore("kv").put({ key: "import.presets", value, updatedAt: Date.now() });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, next);
  return next;
}
