import { readFileSync } from "node:fs";
import { expect, test } from "./fixtures";
import type { Page } from "@playwright/test";
import { FIXTURES, importFiles, JPEG_A, openApp } from "./helpers";

/** The preset library: search, favourites, folders, rename, duplicate, delete, export and create. */

const WARM_FILM = `${FIXTURES}/presets/lightroom-classic-warm-film.xmp`;
const MATTE = `${FIXTURES}/presets/legacy-matte.lrtemplate`;

async function importPresets(page: Page, files: string[]) {
  await page.getByRole("button", { name: "Import presets" }).click();
  await page.getByTestId("preset-file-input").setInputFiles(files);
  await page.getByTestId("save-presets").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

test.beforeEach(async ({ page }) => {
  await openApp(page);
  await importFiles(page, [JPEG_A]);
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().dblclick();
  await expect(page.getByTestId("develop-canvas")).toBeVisible({
    timeout: 60_000,
  });
  await importPresets(page, [WARM_FILM, MATTE]);
});

test("search, favourites, folders, rename, duplicate, delete and export work, also from the keyboard", async ({ page }) => {
  const panel = page.getByTestId("preset-panel");
  const items = panel.getByTestId("preset-item");
  await expect(items).toHaveCount(2);

  // Search matches names and folders.
  const search = panel.getByLabel("Search presets");
  await search.fill("matte");
  await expect(items).toHaveText(["Matte Blue"]);
  await search.fill("film looks");
  await expect(items).toHaveText(["Warm Film 01"]);
  await search.fill("");

  // The row's actions appear when focus is in the row, so they are reachable without a mouse.
  await items.filter({ hasText: "Warm Film 01" }).focus();
  await page.keyboard.press("Tab");
  // Warm Film converts partly: its compatibility badge comes first.
  await expect(
    panel.getByRole("button", {
      name: "Compatibility report for Warm Film 01: partial",
    }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  const favourite = panel.getByRole("button", { name: "Add to favorites" });
  await expect(favourite).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(panel.getByRole("button", { name: "Remove from favorites" })).toBeVisible();
  await panel.getByRole("button", { name: "Favorites only" }).click();
  await expect(items).toHaveText(["Warm Film 01"]);
  await panel.getByRole("button", { name: "Favorites only" }).click();
  await expect(items).toHaveCount(2);

  // The menu opens on its first item; Escape closes it and gives focus back to its button.
  const more = (name: string) => panel.getByRole("button", { name: `More actions for ${name}` });
  const menu = (name: string) => panel.getByRole("menu", { name: `Actions for ${name}` });
  /** With the mouse: hover the row (its actions show), then open its menu. */
  const openMenu = async (name: string) => {
    await items.filter({ hasText: new RegExp(`^${name}$`) }).hover();
    await more(name).click();
  };
  await items.filter({ hasText: "Warm Film 01" }).focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press("Tab"); // badge, favourite, menu
  await expect(more("Warm Film 01")).toBeFocused();
  await expect(more("Warm Film 01")).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Enter");
  await expect(more("Warm Film 01")).toHaveAttribute("aria-expanded", "true");
  await expect(menu("Warm Film 01").getByRole("menuitem", { name: "Rename" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu("Warm Film 01")).toHaveCount(0);
  await expect(more("Warm Film 01")).toBeFocused();

  // Rename from the keyboard.
  page.once("dialog", (d) => void d.accept("Warm Film 02"));
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(items.filter({ hasText: "Warm Film 02" })).toHaveCount(1);
  await expect(more("Warm Film 02")).toBeFocused();

  // Move to a folder of one's own: the library groups by it.
  page.once("dialog", (d) => {
    expect(d.message()).toBe("Folder name");
    expect(d.defaultValue()).toBe("Film Looks");
    void d.accept("Client Looks");
  });
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowDown");
  await expect(menu("Warm Film 02").getByRole("menuitem", { name: "Move to folder…" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(panel.getByRole("heading", { name: "Client Looks" })).toBeVisible();
  await expect(panel.getByRole("heading", { name: "Film Looks" })).toHaveCount(0);
  // The row moved to another list; focus moved with it.
  await expect(items.filter({ hasText: /^Warm Film 02$/ })).toBeFocused();

  // Tab closes the menu and moves on from its button, as in other menus.
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(more("Warm Film 02")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu("Warm Film 02")).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(menu("Warm Film 02")).toHaveCount(0);
  // The next preset (in the folder after "Client Looks") has focus.
  await expect(items.filter({ hasText: "Matte Blue" })).toBeFocused();

  // Duplicate: the copy is independent and has no original file of its own.
  await openMenu("Warm Film 02");
  await menu("Warm Film 02").getByRole("menuitem", { name: "Duplicate" }).click();
  await expect(items.filter({ hasText: "Warm Film 02 copy" })).toHaveCount(1);
  await openMenu("Warm Film 02 copy");
  await expect(
    menu("Warm Film 02 copy").getByRole("menuitem", {
      name: "Download original file",
    }),
  ).toHaveCount(0);

  // Export the copy as .pepreset, delete it, and import it back.
  const pepDownload = page.waitForEvent("download");
  await menu("Warm Film 02 copy").getByRole("menuitem", { name: "Export as .pepreset" }).click();
  const pep = await pepDownload;
  expect(pep.suggestedFilename()).toBe("Warm Film 02 copy.pepreset");
  const pepPath = await pep.path();
  page.once("dialog", (d) => {
    expect(d.message()).toBe('Delete preset "Warm Film 02 copy"?');
    void d.accept();
  });
  await openMenu("Warm Film 02 copy");
  await menu("Warm Film 02 copy").getByRole("menuitem", { name: "Delete" }).click();
  await expect(items.filter({ hasText: "Warm Film 02 copy" })).toHaveCount(0);
  // The row is gone: focus goes to the search field rather than the page.
  await expect(panel.getByLabel("Search presets")).toBeFocused();
  await page.getByRole("button", { name: "Import presets" }).click();
  await page.getByTestId("preset-file-input").setInputFiles({
    name: "Warm Film 02 copy.pepreset",
    mimeType: "application/json",
    buffer: readFileSync(pepPath),
  });
  await expect(page.getByRole("dialog")).toContainText("Warm Film 02 copy");
  await page.getByTestId("save-presets").click();
  await expect(items.filter({ hasText: "Warm Film 02 copy" })).toHaveCount(1);

  // The imported original file is kept and comes back byte for byte.
  await openMenu("Warm Film 02");
  const originalDownload = page.waitForEvent("download");
  await menu("Warm Film 02").getByRole("menuitem", { name: "Download original file" }).click();
  const original = await originalDownload;
  expect(original.suggestedFilename()).toBe("lightroom-classic-warm-film.xmp");
  expect(readFileSync(await original.path()).equals(readFileSync(WARM_FILM))).toBe(true);

  // Names, the folder and the favourite are stored.
  await page.reload();
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().dblclick();
  await expect(page.getByTestId("develop-canvas")).toBeVisible({ timeout: 60_000 });
  await expect(panel.getByRole("heading", { name: "Client Looks" })).toBeVisible();
  await expect(items.filter({ hasText: /^Warm Film 02$/ })).toHaveCount(1);
  await panel.getByRole("button", { name: "Favorites only" }).click();
  await expect(items).toHaveText(["Warm Film 02"]);
});

test("a preset made from the current settings goes into the chosen folder and brings the settings back", async ({ page }) => {
  const panel = page.getByTestId("preset-panel");
  const exposure = page.getByRole("button", { name: "Edit Exposure value" });
  await page.getByRole("slider", { name: /^Exposure/ }).focus();
  await page.keyboard.press("PageUp");
  await page.keyboard.press("PageUp");
  const edited = await exposure.textContent();
  expect(edited).not.toBe("0.00");

  await panel.getByRole("button", { name: "Create preset from current settings" }).click();
  const dialog = page.getByRole("dialog", { name: "New preset" });
  await dialog.getByLabel("Preset name").fill("Bright");
  await expect(dialog.getByLabel("Folder")).toHaveValue("User Presets");
  await dialog.getByLabel("Folder").fill("Client work");
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(panel.getByRole("heading", { name: "Client work" })).toBeVisible();

  // Another preset changes the exposure; ours brings the edited value back.
  await panel.getByTestId("preset-item").filter({ hasText: "Matte Blue" }).click();
  await expect(exposure).not.toHaveText(edited!);
  await panel.getByTestId("preset-item").filter({ hasText: "Bright" }).click();
  await expect(exposure).toHaveText(edited!);
  await expect(page.getByTestId("history-list").locator('[aria-current="step"]')).toContainText("Preset: Bright");
});

test("the category filter and the newest-first sort", async ({ page }) => {
  const panel = page.getByTestId("preset-panel");
  const items = panel.getByTestId("preset-item");
  const create = async (name: string, category: string) => {
    await panel.getByRole("button", { name: "Create preset from current settings" }).click();
    const dialog = page.getByRole("dialog", { name: "New preset" });
    await dialog.getByLabel("Preset name").fill(name);
    await dialog.getByLabel("Folder").fill("Mine");
    await dialog.getByLabel("Category").selectOption(category);
    await dialog.getByRole("button", { name: "Create" }).click();
    await expect(dialog).toHaveCount(0);
  };
  // Made in this order, so newest first is the reverse of by name.
  await create("Alpha", "Portrait");
  await create("Zeta", "User");

  const search = panel.getByLabel("Search presets");
  await search.fill("mine");
  await expect(items).toHaveText(["Alpha", "Zeta"]);
  await panel.getByLabel("Sort presets").selectOption({ label: "Newest" });
  await expect(items).toHaveText(["Zeta", "Alpha"]);
  await panel.getByLabel("Sort presets").selectOption({ label: "Name" });
  await expect(items).toHaveText(["Alpha", "Zeta"]);
  await search.fill("");

  const category = panel.getByLabel("Preset category");
  await expect(items).toHaveCount(4);
  await category.selectOption("Portrait");
  await expect(items).toHaveText(["Alpha"]);
  await category.selectOption("User");
  await expect(items).toHaveText(["Zeta"]);
  await category.selectOption("Imported");
  await expect(items).toHaveCount(2);
  await expect(items.filter({ hasText: "Warm Film 01" })).toHaveCount(1);
  await expect(items.filter({ hasText: "Matte Blue" })).toHaveCount(1);
  await category.selectOption("Wedding");
  await expect(items).toHaveCount(0);
  await category.selectOption({ label: "All categories" });
  await expect(items).toHaveCount(4);
});
