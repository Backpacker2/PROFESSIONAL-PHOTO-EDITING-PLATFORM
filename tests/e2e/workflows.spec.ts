import { readFile } from "node:fs/promises";
import { expect, test } from "./fixtures";
import { importFiles, JPEG_A, JPEG_B, openApp } from "./helpers";

test.beforeEach(async ({ page }) => {
  await openApp(page);
});

test("Quick cull: the user picks in the loupe, then the picks are labelled and collected in an album", async ({ page }) => {
  await importFiles(page, [JPEG_A, JPEG_B]);
  const tiles = page.getByTestId("photo-grid").locator("[data-photo-id]");
  // Library filters do not apply during a workflow step (a pick would vanish from "Unflagged").
  await page.getByLabel("Flag").selectOption("unflagged");

  await page.getByTestId("open-workflows").click();
  const dialog = page.getByRole("dialog", { name: "Workflows" });
  await dialog.getByRole("button", { name: "Quick cull" }).click();
  await dialog.getByTestId("run-workflow").click();
  await expect(dialog).toHaveCount(0);

  // Manual cull step: the loupe shows the first photo; pick it and continue.
  const runner = page.getByTestId("workflow-runner");
  await expect(runner).toHaveAttribute("data-status", "waiting");
  await expect(page.getByTestId("loupe")).toBeVisible();
  await expect(page.getByTestId("workflow-source")).toContainText("Workflow: Quick cull");
  const shown = page.getByTestId("loupe").locator("img");
  const before = await shown.getAttribute("alt");
  await page.keyboard.press("p");
  // The picked photo stays in the filmstrip (with its badge) and in the loupe.
  await expect(page.getByTestId("filmstrip").getByRole("img", { name: "Picked" })).toHaveCount(1);
  await expect(page.getByTestId("filmstrip").locator("[data-photo-id]")).toHaveCount(2);
  await expect(shown).toHaveAttribute("alt", before!);
  await expect(page.getByTestId("workflow-source")).toContainText("2");
  await runner.getByTestId("workflow-continue").click();

  await expect(runner).toHaveAttribute("data-status", "done");
  await expect(runner.getByTestId("workflow-log")).toContainText("1 photo of 2 kept");
  await expect(runner.getByTestId("workflow-log")).toContainText("1 photo added to “Selects”");
  await runner.getByRole("button", { name: "Close" }).click();
  await expect(runner).toHaveCount(0);

  // The album holds the pick, and the pick carries the green label.
  await page.keyboard.press("g");
  await page.getByRole("button", { name: "Clear filters" }).click();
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

test("import step, editing and resetting a built-in, duplicate/delete, develop step and export step", async ({ page }) => {
  const dialog = page.getByRole("dialog", { name: "Workflows" });
  const runner = page.getByTestId("workflow-runner");
  const log = runner.getByTestId("workflow-log");

  // Import & organise: the import step opens the import dialog; the imported photos become the set.
  await page.getByTestId("open-workflows").click();
  await dialog.getByRole("button", { name: "Import & organise" }).click();
  await dialog.getByTestId("run-workflow").click();
  await page.locator("input[type=file]:not([webkitdirectory])").setInputFiles([JPEG_A, JPEG_B]);
  await page.getByRole("button", { name: "Import 2 photos" }).click();
  await expect(page.getByTestId("import-report")).toContainText("2 imported", { timeout: 120_000 });
  await page.getByRole("button", { name: "Done" }).click();
  await runner.getByTestId("workflow-continue").click();
  await expect(runner).toHaveAttribute("data-status", "done");
  await expect(log).toContainText("Import photos: 2 photos imported");
  await expect(log).toContainText("keywords added to 2 photos");
  await expect(log).toContainText("2 photos added to “New imports”");
  await runner.getByRole("button", { name: "Close" }).click();

  // Edit a built-in, then reset it; duplicate a workflow and delete the copy.
  await page.getByTestId("open-workflows").click();
  await dialog.getByRole("button", { name: "Quick cull" }).click();
  await dialog.getByRole("button", { name: "Edit" }).click();
  await dialog.getByLabel("Workflow name").fill("Quick cull, strict");
  await dialog.getByTestId("save-workflow").click();
  await expect(dialog.getByRole("button", { name: "Quick cull, strict (edited)" })).toBeVisible();
  await dialog.getByRole("button", { name: "Reset to default" }).click();
  await expect(dialog.getByRole("button", { name: "Quick cull", exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Duplicate" }).click();
  await expect(dialog.getByRole("button", { name: "Quick cull copy" })).toHaveAttribute("aria-pressed", "true");
  page.once("dialog", (d) => d.accept());
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(dialog.getByRole("button", { name: "Quick cull copy" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // On one selected photo: a develop step (only the run's photo is shown), then an export step.
  const filmstrip = page.getByTestId("filmstrip").locator("[data-photo-id]");
  await expect(filmstrip).toHaveCount(2);
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().click();
  await page.getByTestId("open-workflows").click();
  await dialog.getByRole("button", { name: "New" }).click();
  await dialog.getByLabel("Workflow name").fill("Edit & export");
  await dialog.getByLabel("Step type").selectOption({ label: "Edit in Develop" });
  await dialog.getByRole("button", { name: "Add step" }).click();
  await dialog.getByLabel("Step type").selectOption({ label: "Export" });
  await dialog.getByRole("button", { name: "Add step" }).click();
  await dialog.getByLabel("Export preset of step 2").selectOption({ label: "Web 2048 px (sRGB)" });
  await dialog.getByTestId("save-workflow").click();
  await expect(dialog.getByTestId("run-workflow")).toHaveText("Run on 1 photo");
  await dialog.getByTestId("run-workflow").click();

  await expect(page.getByTestId("develop-canvas")).toBeVisible({ timeout: 60_000 });
  await expect(filmstrip).toHaveCount(1);
  const download = page.waitForEvent("download", { timeout: 120_000 });
  await runner.getByTestId("workflow-continue").click();
  await expect(runner).toHaveAttribute("data-status", "done");
  await expect(log).toContainText("export of 1 photo queued");
  expect((await download).suggestedFilename()).toMatch(/\.jpg$/);
  await expect(filmstrip).toHaveCount(2); // the view is back to all photos
});

test("workflow steps are reordered by dragging them", async ({ page }) => {
  await page.getByTestId("open-workflows").click();
  const dialog = page.getByRole("dialog", { name: "Workflows" });
  await dialog.getByRole("button", { name: "New" }).click();
  await dialog.getByLabel("Workflow name").fill("Order");
  for (const label of ["Set rating", "Add keywords", "Set flag"]) {
    await dialog.getByLabel("Step type").selectOption({ label });
    await dialog.getByRole("button", { name: "Add step" }).click();
  }
  const steps = dialog.getByTestId("workflow-step");
  // A step's title is "N. Label" in text nodes, followed by a "manual"/"automatic" tag.
  const order = () =>
    steps.evaluateAll((items) =>
      items.map((li) =>
        [...(li.querySelector(".font-medium")?.childNodes ?? [])]
          .filter((n) => n.nodeType === Node.TEXT_NODE)
          .map((n) => n.textContent)
          .join("")
          .replace(/^\d+\.\s*/, "")
          .trim(),
      ),
    );
  await expect.poll(order).toEqual(["Set rating", "Add keywords", "Set flag"]);

  // The first step, dragged by its handle onto the last, goes last.
  await steps.nth(0).getByText("⋮⋮").dragTo(steps.nth(2));
  await expect.poll(order).toEqual(["Add keywords", "Set flag", "Set rating"]);
  // The last onto the first goes first.
  await steps.nth(2).getByText("⋮⋮").dragTo(steps.nth(0));
  await expect.poll(order).toEqual(["Set rating", "Add keywords", "Set flag"]);
  // Dropped on itself, nothing moves.
  await steps.nth(1).getByText("⋮⋮").dragTo(steps.nth(1));
  await expect.poll(order).toEqual(["Set rating", "Add keywords", "Set flag"]);
});
