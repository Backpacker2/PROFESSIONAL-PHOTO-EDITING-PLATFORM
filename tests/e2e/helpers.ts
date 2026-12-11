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
