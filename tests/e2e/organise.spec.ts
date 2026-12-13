import { expect, test } from "./fixtures";
import type { Page } from "@playwright/test";
import { importFiles, JPEG_A, JPEG_B, openApp } from "./helpers";

/** Organising the library: albums, smart collections and stacks, as the user does it. */

/** Answers the next browser dialogs (prompt/confirm) in order. */
function answerDialogs(page: Page, answers: (string | boolean)[]): void {
  const queue = [...answers];
  const handler = async (dialog: import("@playwright/test").Dialog) => {
    const answer = queue.shift();
    if (queue.length === 0) page.off("dialog", handler);
    if (answer === false) await dialog.dismiss();
    else await dialog.accept(typeof answer === "string" ? answer : undefined);
  };
  page.on("dialog", handler);
}

const sources = (page: Page) => page.getByRole("complementary").first();
const tiles = (page: Page) => page.getByTestId("photo-grid").locator("[data-photo-id]");

test.beforeEach(async ({ page }) => {
  await openApp(page);
  await importFiles(page, [JPEG_A, JPEG_B]);
});

test("albums: create with the selection, add, open, rename, delete (photos are kept), survive a reload", async ({ page }) => {
  await tiles(page).first().click();
  answerDialogs(page, ["Trip", true]);
  await sources(page).getByRole("button", { name: "New album" }).click();
  const trip = sources(page).getByRole("button", { name: "Trip 1", exact: true });
  await expect(trip).toBeVisible();

  // The other photo joins through the context menu, used with the keyboard.
  await tiles(page).nth(1).click();
  await tiles(page).nth(1).click({ button: "right" });
  const menu = page.getByRole("menu", { name: "Photo actions" });
  await expect(menu.getByRole("menuitem").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  // Focus went back to the library: its shortcuts work again.
  await page.keyboard.press("3");
  await expect(tiles(page).nth(1).getByLabel("3 stars")).toBeVisible();
  await tiles(page).nth(1).click({ button: "right" });
  await page.keyboard.press("End");
  await expect(menu.getByRole("menuitem", { name: "Move to trash" })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(menu.getByRole("menuitem", { name: "Add to “Trip”" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu).toHaveCount(0);
  await expect(sources(page).getByRole("button", { name: "Trip 2", exact: true })).toBeVisible();

  await page.reload();
  await expect(page.getByText("Opening catalog…")).toHaveCount(0, { timeout: 60_000 });
  await sources(page).getByRole("button", { name: "Trip 2", exact: true }).click();
  await expect(page.getByTestId("photo-count")).toHaveText("2 photos");

  answerDialogs(page, ["Holiday"]);
  await sources(page).getByRole("button", { name: "Rename" }).click();
  await expect(sources(page).getByRole("button", { name: "Holiday 2", exact: true })).toBeVisible();

  answerDialogs(page, [true]);
  await sources(page).getByRole("button", { name: "Delete album (photos are kept)" }).click();
  await expect(sources(page).getByText("No albums yet.")).toBeVisible();
  // Viewing the deleted album falls back to all photos; both photos are still there.
  await expect(page.getByTestId("photo-count")).toHaveText("2 photos");
});

test("smart collections follow their rules live and can be edited", async ({ page }) => {
  // Rate the first photo 4 stars.
  await tiles(page).first().click();
  await page.keyboard.press("4");

  await sources(page).getByRole("button", { name: "New smart collection" }).click();
  const dialog = page.getByRole("dialog", { name: "New smart collection" });
  await dialog.getByLabel("Collection name").fill("Good ones");
  await dialog.getByLabel("Rule 1 field").selectOption("rating");
  await dialog.getByLabel("Rule 1 condition").selectOption("gte");
  await dialog.getByLabel("Rule 1 value").fill("3");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toHaveCount(0);

  await sources(page).getByRole("button", { name: "Good ones" }).click();
  await expect(page.getByTestId("photo-count")).toHaveText("1 photo");

  // Edit the rules: rating ≥ 3 OR file type is jpeg → both.
  await sources(page).getByRole("button", { name: "Edit rules" }).click();
  const edit = page.getByRole("dialog", { name: "Smart collection: Good ones" });
  await edit.getByRole("button", { name: "Add rule" }).click();
  await edit.getByLabel("Rule 2 field").selectOption("kind");
  await edit.getByLabel("Rule 2 value").selectOption("jpeg");
  await edit.getByLabel("Match").selectOption("any");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("photo-count")).toHaveText("2 photos");

  // Back to "all": the second rule must also hold; a rating change shows at once.
  await sources(page).getByRole("button", { name: "Edit rules" }).click();
  await page.getByRole("dialog", { name: "Smart collection: Good ones" }).getByLabel("Match").selectOption("all");
  await page.getByRole("dialog", { name: "Smart collection: Good ones" }).getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("photo-count")).toHaveText("1 photo");
  await tiles(page).first().click();
  await page.keyboard.press("1");
  await expect(page.getByTestId("photo-count")).toHaveText("0 photos");
});

test("smart collections select by camera, ISO, aperture, capture date and shutter speed", async ({ page }) => {
  // Model A: 15 June 2024, Model B: 16 June 2024; both ISO 200, f/2.8, 1/250.
  const count = page.getByTestId("photo-count");
  const names = () => tiles(page).locator("img").evaluateAll((imgs) => imgs.map((i) => (i as HTMLImageElement).alt).sort());
  await sources(page).getByRole("button", { name: "New smart collection" }).click();
  const dialog = page.getByRole("dialog", { name: "New smart collection" });
  await dialog.getByLabel("Collection name").fill("Shoot");
  await dialog.getByLabel("Rule 1 field").selectOption("camera");
  await dialog.getByLabel("Rule 1 value").fill("model b");
  await dialog.getByRole("button", { name: "Add rule" }).click();
  await dialog.getByLabel("Rule 2 field").selectOption("iso");
  await dialog.getByLabel("Rule 2 condition").selectOption("lte");
  await dialog.getByLabel("Rule 2 value").fill("200");
  await dialog.getByRole("button", { name: "Add rule" }).click();
  await dialog.getByLabel("Rule 3 field").selectOption("aperture");
  await dialog.getByLabel("Rule 3 condition").selectOption("eq");
  await dialog.getByLabel("Rule 3 value").fill("2.8");
  await dialog.getByRole("button", { name: "Save" }).click();
  await sources(page).getByRole("button", { name: /^Shoot/ }).click();
  await expect(count).toHaveText("1 photo");
  await expect.poll(names).toEqual(["gradient-b.jpg"]);

  // Capture date, by calendar day and including the day: on or before 15 June → A only.
  const editRules = async () => {
    await sources(page).getByRole("button", { name: "Edit rules" }).click();
    return page.getByRole("dialog", { name: "Smart collection: Shoot" });
  };
  let edit = await editRules();
  await edit.getByLabel("Rule 1 field").selectOption("captureDate");
  await edit.getByLabel("Rule 1 condition").selectOption("lte");
  await edit.getByLabel("Rule 1 value").fill("2024-06-15");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(count).toHaveText("1 photo");
  await expect.poll(names).toEqual(["gradient-a.jpg"]);
  // On or after 15 June → both; on or after 16 June → B.
  edit = await editRules();
  await edit.getByLabel("Rule 1 condition").selectOption("gte");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(count).toHaveText("2 photos");
  edit = await editRules();
  await expect(edit.getByLabel("Rule 1 value")).toHaveValue("2024-06-15");
  await edit.getByLabel("Rule 1 value").fill("2024-06-16");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(count).toHaveText("1 photo");
  await expect.poll(names).toEqual(["gradient-b.jpg"]);

  // Shutter speed, typed as photographers write it: 1/250 is "this fast or faster", 1/500 is not.
  edit = await editRules();
  await edit.getByLabel("Rule 1 field").selectOption("shutter");
  await expect(edit.getByLabel("Rule 1 condition")).toHaveValue("lte");
  await edit.getByLabel("Rule 1 value").fill("1/250");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(count).toHaveText("2 photos");
  edit = await editRules();
  await expect(edit.getByLabel("Rule 1 value")).toHaveValue("1/250");
  await edit.getByLabel("Rule 1 value").fill("fast");
  await expect(edit.getByLabel("Rule 1 value")).toHaveAttribute("aria-invalid", "true");
  await edit.getByLabel("Rule 1 value").fill("1/500 s");
  await expect(edit.getByLabel("Rule 1 value")).toHaveAttribute("aria-invalid", "false");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(count).toHaveText("0 photos");
  edit = await editRules();
  await edit.getByLabel("Rule 1 condition").selectOption("gte");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(count).toHaveText("2 photos");
  // Removing the first of two shutter rules leaves the second one's value in its row.
  edit = await editRules();
  await edit.getByLabel("Rule 2 field").selectOption("shutter");
  await edit.getByLabel("Rule 2 value").fill("1/30");
  await expect(edit.getByLabel("Rule 1 value")).toHaveValue("1/500");
  await edit.getByRole("button", { name: "Remove rule" }).first().click();
  await expect(edit.getByLabel("Rule 3 value")).toHaveCount(0);
  await expect(edit.getByLabel("Rule 1 value")).toHaveValue("1/30");
  await expect(edit.getByLabel("Rule 1 condition")).toHaveValue("lte");
});

test("stacks: group photos into a stack shown as one tile, then unstack", async ({ page }) => {
  await tiles(page).first().click();
  await page.keyboard.press("Control+A");
  await tiles(page).first().click({ button: "right" });
  await page.getByTestId("menu-stack").click();
  await expect(tiles(page)).toHaveCount(1);
  await expect(tiles(page).first().getByRole("img", { name: "Stack of 2" })).toBeVisible();
  await expect(page.getByTestId("photo-count")).toHaveText("1 photo");

  // Stacks survive a reload.
  await page.reload();
  await expect(page.getByText("Opening catalog…")).toHaveCount(0, { timeout: 60_000 });
  await expect(tiles(page)).toHaveCount(1);

  await tiles(page).first().click();
  await tiles(page).first().click({ button: "right" });
  await page.getByTestId("menu-unstack").click();
  await expect(tiles(page)).toHaveCount(2);
  await expect(page.getByRole("img", { name: /Stack of/ })).toHaveCount(0);
});

test("the filter bar filters by camera and by the days photos were taken", async ({ page }) => {
  // Model A: 15 June 2024, Model B: 16 June 2024.
  const count = page.getByTestId("photo-count");
  const names = () => tiles(page).locator("img").evaluateAll((imgs) => imgs.map((i) => (i as HTMLImageElement).alt).sort());
  const camera = page.getByLabel("Camera", { exact: true });
  await expect(camera.locator("option")).toHaveText(["Any camera", "TestCam Model A", "TestCam Model B"]);
  await camera.selectOption("TestCam Model A");
  await expect(count).toHaveText("1 photo");
  await expect.poll(names).toEqual(["gradient-a.jpg"]);
  await camera.selectOption("");
  await expect(count).toHaveText("2 photos");

  // Days are included: from 16 June keeps B (taken at 09:05 that day), until 15 June keeps A.
  const from = page.getByLabel("Taken on or after");
  const until = page.getByLabel("Taken on or before");
  await from.fill("2024-06-16");
  await expect(count).toHaveText("1 photo");
  await expect.poll(names).toEqual(["gradient-b.jpg"]);
  await from.fill("");
  await until.fill("2024-06-15");
  await expect(count).toHaveText("1 photo");
  await expect.poll(names).toEqual(["gradient-a.jpg"]);
  await from.fill("2024-06-15");
  await until.fill("2024-06-16");
  await expect(count).toHaveText("2 photos");
  // Combined with the camera; Clear filters resets every field.
  await camera.selectOption("TestCam Model B");
  await expect.poll(names).toEqual(["gradient-b.jpg"]);
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(count).toHaveText("2 photos");
  await expect(camera).toHaveValue("");
  await expect(from).toHaveValue("");
  await expect(until).toHaveValue("");
});
