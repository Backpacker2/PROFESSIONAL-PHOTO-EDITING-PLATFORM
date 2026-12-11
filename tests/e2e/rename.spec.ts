import { expect, test } from "@playwright/test";
import { importFiles, JPEG_A, JPEG_B, openApp } from "./helpers";

test("batch rename gives the selection new names from a template, in library order", async ({ page }) => {
  await openApp(page);
  await importFiles(page, [JPEG_A, JPEG_B]);
  await page.getByRole("radio", { name: "List" }).click();
  const list = page.getByTestId("library-view");
  await expect(list.getByText("gradient-a.jpg")).toBeVisible();

  // Select everything and press F2.
  await list.locator("[data-photo-id]").first().click();
  await page.keyboard.press("Control+a");
  await page.keyboard.press("F2");
  const dialog = page.getByRole("dialog", { name: "Rename 2 photos" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Name template").fill("trip-{seq:2}");
  await dialog.getByLabel("Start number").fill("5");
  const preview = dialog.getByRole("list", { name: "Rename preview" });
  const shown = await list.locator("[data-photo-id]").allInnerTexts();
  const firstShown = shown[0].includes("gradient-a.jpg") ? "gradient-a.jpg" : "gradient-b.jpg";
  await expect(preview.getByRole("listitem").first()).toHaveText(`${firstShown} → trip-05.jpg`);
  await dialog.getByTestId("rename-apply").click();
  await expect(dialog).toHaveCount(0);
  await expect(list.getByText("trip-05.jpg")).toBeVisible();
  await expect(list.getByText("trip-06.jpg")).toBeVisible();
  await expect(list.getByText("gradient-a.jpg")).toHaveCount(0);

  // A single photo through the context menu; the name survives a reload.
  await list.getByText("trip-06.jpg").click(); // select only this one
  await list.getByText("trip-06.jpg").click({ button: "right" });
  await page.getByTestId("menu-rename").click();
  const one = page.getByRole("dialog", { name: "Rename 1 photo" });
  await one.getByLabel("Name template").fill("beach");
  await expect(one.getByRole("list", { name: "Rename preview" })).toContainText("trip-06.jpg → beach.jpg");
  await one.getByTestId("rename-apply").click();
  await expect(one).toHaveCount(0);
  await expect(list.getByText("beach.jpg")).toBeVisible();
  await page.reload();
  await expect(page.getByText("Opening catalog…")).toHaveCount(0, { timeout: 60_000 });
  await page.getByRole("radio", { name: "List" }).click();
  await expect(page.getByTestId("library-view").getByText("beach.jpg")).toBeVisible();
  await expect(page.getByTestId("library-view").getByText("trip-05.jpg")).toBeVisible();
});
