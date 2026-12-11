import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { importFiles, JPEG_A, JPEG_B, openApp } from "./helpers";

test.beforeEach(async ({ page }) => {
  await openApp(page);
});

test("Quick cull: the user picks in the loupe, then the picks are labelled and collected in an album", async ({ page }) => {
  await importFiles(page, [JPEG_A, JPEG_B]);
  const tiles = page.getByTestId("photo-grid").locator("[data-photo-id]");

  await page.getByTestId("open-workflows").click();
  const dialog = page.getByRole("dialog", { name: "Workflows" });
  await dialog.getByRole("button", { name: "Quick cull" }).click();
  await dialog.getByTestId("run-workflow").click();
  await expect(dialog).toHaveCount(0);

  // Manual cull step: the loupe shows the first photo; pick it and continue.
  const runner = page.getByTestId("workflow-runner");
  await expect(runner).toHaveAttribute("data-status", "waiting");
  await expect(page.getByTestId("loupe")).toBeVisible();
  await page.keyboard.press("p");
  await runner.getByTestId("workflow-continue").click();

  await expect(runner).toHaveAttribute("data-status", "done");
  await expect(runner.getByTestId("workflow-log")).toContainText("1 photo of 2 kept");
  await expect(runner.getByTestId("workflow-log")).toContainText("1 photo added to “Selects”");
  await runner.getByRole("button", { name: "Close" }).click();
  await expect(runner).toHaveCount(0);

  // The album holds the pick, and the pick carries the green label.
  await page.keyboard.press("g");
  await page.getByRole("button", { name: /^Selects/ }).click();
  await expect(tiles).toHaveCount(1);
  await page.getByRole("radio", { name: "green label" }).click();
  await expect(tiles).toHaveCount(1);
});

test("builds a workflow with reordering and a confirmation step, runs it, and exports/imports it", async ({ page }) => {
  await importFiles(page, [JPEG_A, JPEG_B]);
  const tiles = page.getByTestId("photo-grid").locator("[data-photo-id]");

  await page.getByTestId("open-workflows").click();
  const dialog = page.getByRole("dialog", { name: "Workflows" });
  await dialog.getByRole("button", { name: "New" }).click();
  await dialog.getByLabel("Workflow name").fill("Rate & tag");
  await dialog.getByLabel("Step type").selectOption({ label: "Set rating" });
  await dialog.getByRole("button", { name: "Add step" }).click();
  await dialog.getByLabel("Rating of step 1").selectOption({ label: "4★" });
  await dialog.getByText("Ask before running this step").check();
  await dialog.getByLabel("Step type").selectOption({ label: "Add keywords" });
  await dialog.getByRole("button", { name: "Add step" }).click();
  await dialog.getByLabel("Keywords of step 2").fill("trip, summer");
  await dialog.getByLabel("Keywords of step 2").blur();
  await dialog.getByRole("button", { name: "Move step 2 up" }).click();
  await dialog.getByTestId("save-workflow").click();

  const steps = dialog.getByTestId("workflow-steps").locator("li");
  await expect(steps).toHaveCount(2);
  await expect(steps.nth(0)).toContainText("trip, summer");
  await expect(steps.nth(1)).toContainText("asks first");

  // Export the workflow file and import it again as a copy.
  const download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Export…" }).click();
  const file = await (await download).path();
  await dialog.getByTestId("workflow-file-input").setInputFiles({ name: "rate.peworkflow", mimeType: "application/json", buffer: await readFile(file) });
  await expect(dialog.getByRole("button", { name: "Rate & tag" })).toHaveCount(2);

  // Run: keywords are added straight away, the rating waits for confirmation.
  await dialog.getByTestId("run-workflow").click();
  const runner = page.getByTestId("workflow-runner");
  await expect(runner).toHaveAttribute("data-status", "waiting");
  await expect(runner).toContainText("Run this step now?");
  await expect(runner.getByTestId("workflow-log")).toContainText("keywords added to 2 photos");
  await page.getByLabel("Minimum rating").selectOption("4");
  await expect(tiles).toHaveCount(0);
  await runner.getByTestId("workflow-continue").click();
  await expect(runner).toHaveAttribute("data-status", "done");
  await expect(tiles).toHaveCount(2);

  await page.getByRole("button", { name: "Clear filters" }).click();
  await page.getByLabel("Search photos").fill("summer");
  await expect(tiles).toHaveCount(2);

  // Stored in the browser.
  await page.reload();
  await expect(page.getByText("Opening catalog…")).toHaveCount(0, { timeout: 60_000 });
  await page.getByTestId("open-workflows").click();
  await expect(page.getByRole("dialog", { name: "Workflows" }).getByRole("button", { name: "Rate & tag" })).toHaveCount(2);
});
