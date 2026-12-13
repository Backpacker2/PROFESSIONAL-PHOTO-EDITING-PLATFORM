import { expect, test } from "./fixtures";
import { importFiles, JPEG_A, openApp } from "./helpers";

test.beforeEach(async ({ page }) => {
  await openApp(page);
});

test("built-in workspaces change the layout; a customised one is saved, survives a reload and can be deleted", async ({ page }) => {
  await importFiles(page, [JPEG_A]);
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().dblclick();
  await expect(page.getByTestId("develop-canvas")).toBeVisible({ timeout: 60_000 });
  const select = page.getByTestId("workspace-select");
  const right = page.getByTestId("right-panel");
  const sections = right.locator("[data-section]");

  // Focus: no left column, no filmstrip, Basic pinned at the top. (Clicking the select focuses
  // it; selectOption alone would not.)
  await select.focus();
  await select.selectOption({ label: "Focus (minimal)" });
  await expect(page.getByTestId("left-panel")).toHaveCount(0);
  await expect(page.getByTestId("filmstrip")).toHaveCount(0);
  await expect(sections.first()).toHaveAttribute("data-section", "basic");
  await expect(right.getByRole("button", { name: /^Basic/ })).toBeDisabled();
  await expect(right.locator('[data-section="toneCurve"]')).toHaveCount(0);
  // The select gives the keyboard back: P picks the photo instead of jumping to "Portrait".
  await expect(select).not.toBeFocused();
  await page.keyboard.press("p");
  await expect(select.locator("option:checked")).toHaveText("Focus (minimal)");

  // Essentials: every panel, both columns, filmstrip.
  await select.selectOption({ label: "Essentials" });
  await expect(page.getByTestId("left-panel")).toBeVisible();
  await expect(page.getByTestId("filmstrip")).toBeVisible();
  await expect(right.locator('[data-section="calibration"]')).toHaveCount(1);

  // Customise: pin Tone Curve, hide Effects, move Detail to the left, rename.
  await page.getByRole("button", { name: "Customize workspace" }).click();
  const dialog = page.getByRole("dialog", { name: "Customize workspace" });
  await dialog.getByLabel("Workspace name").fill("My grading");
  await dialog.getByRole("button", { name: "Pin Tone Curve" }).click();
  await dialog.getByRole("button", { name: "Hide Effects" }).click();
  await dialog.getByRole("button", { name: "Move Detail to the left column" }).click();
  await dialog.getByTestId("save-workspace").click();

  await expect(select.locator("option:checked")).toHaveText("My grading");
  await expect(sections.first()).toHaveAttribute("data-section", "toneCurve");
  await expect(right.locator('[data-section="effects"]')).toHaveCount(0);
  await expect(page.getByTestId("left-panel").locator('[data-section="detail"]')).toHaveCount(1);

  // Stored in the browser: the same layout after a reload.
  await page.reload();
  await expect(page.getByText("Opening catalog…")).toHaveCount(0, { timeout: 60_000 });
  await expect(select.locator("option:checked")).toHaveText("My grading");
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().dblclick();
  await expect(sections.first()).toHaveAttribute("data-section", "toneCurve");
  await expect(right.locator('[data-section="effects"]')).toHaveCount(0);
  await expect(page.getByTestId("left-panel").locator('[data-section="detail"]')).toHaveCount(1);

  // Built-in workspaces are untouched; deleting the custom one returns to Essentials.
  await select.selectOption({ label: "Essentials" });
  await select.selectOption({ label: "My grading" });
  await page.getByRole("button", { name: "Customize workspace" }).click();
  page.once("dialog", (d) => d.accept());
  await page.getByRole("dialog", { name: "Customize workspace" }).getByRole("button", { name: "Delete" }).click();
  await expect(select.locator("option:checked")).toHaveText("Essentials");
  await expect(select.locator("option", { hasText: "My grading" })).toHaveCount(0);
});

test("panels are moved in the workspace dialog by dragging them, within a column and to the other one", async ({ page }) => {
  await page.getByRole("button", { name: "Customize workspace" }).click();
  const dialog = page.getByRole("dialog", { name: "Customize workspace" });
  const left = dialog.getByRole("region", { name: "Left column" });
  const right = dialog.getByRole("region", { name: "Right column" });
  const order = (column: typeof left) => column.locator("li [data-panel-title]").allTextContents();
  const before = await order(right);
  expect(before.length).toBeGreaterThan(3);
  const grip = (title: string) => dialog.getByTestId(/^ws-panel-/).filter({ hasText: title }).getByText("⋮⋮");

  // The first panel, dropped on the third, takes the third's place.
  await grip(before[0]).dragTo(right.locator("li").nth(2));
  await expect.poll(() => order(right)).toEqual([before[1], before[2], before[0], ...before.slice(3)]);
  // The last one dropped on the first goes first.
  const last = before[before.length - 1];
  await grip(last).dragTo(right.locator("li").nth(0));
  await expect.poll(() => order(right)).toEqual([last, before[1], before[2], before[0], ...before.slice(3, -1)]);

  // To the other column: dropped on a panel there it goes before it; dropped below the panels, last.
  const leftBefore = await order(left);
  await grip(before[1]).dragTo(left.locator("li").nth(0));
  await expect.poll(() => order(left)).toEqual([before[1], ...leftBefore]);
  await grip(before[2]).dragTo(left.locator("ul"), { targetPosition: { x: 10, y: (await left.locator("ul").boundingBox())!.height - 3 } });
  await expect.poll(() => order(left)).toEqual([before[1], ...leftBefore, before[2]]);
  await expect.poll(() => order(right)).toEqual([last, before[0], ...before.slice(3, -1)]);

  // Saved like any other change.
  await dialog.getByTestId("save-workspace").click();
  await page.getByRole("button", { name: "Customize workspace" }).click();
  await expect.poll(() => order(page.getByRole("dialog", { name: "Customize workspace" }).getByRole("region", { name: "Left column" }))).toEqual([
    before[1],
    ...leftBefore,
    before[2],
  ]);
});
