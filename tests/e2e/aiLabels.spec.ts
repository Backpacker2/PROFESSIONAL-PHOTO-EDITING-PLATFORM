import { expect, test } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { FIXTURES, importFiles, JPEG_A, openApp } from "./helpers";

/** Content search with the real on-device models (skipped without the photo or the models). */
const PORTRAIT = path.join(FIXTURES, "ai/portrait.jpg");
const MODELS = path.resolve(__dirname, "../../public/models");
const available =
  fs.existsSync(PORTRAIT) && ["efficientdet_lite0.tflite", "efficientnet_lite0.tflite"].every((f) => fs.existsSync(path.join(MODELS, f)));

test("imported photos are labelled on the device and found by what they show", async ({ page }) => {
  test.skip(!available, "AI test photo or models missing (npm run fixtures, npm run models)");
  await openApp(page);
  await importFiles(page, [PORTRAIT, JPEG_A]);
  const search = page.getByTestId("search");
  const count = page.getByTestId("photo-count");

  await search.fill("person");
  await expect(count).toHaveText("1 photo", { timeout: 60_000 });
  await expect(page.getByTestId("photo-grid").locator("[data-photo-id]")).toHaveCount(1);
  await search.fill("people");
  await expect(count).toHaveText("1 photo");
  await search.fill("cheeseburger");
  await expect(count).toHaveText("0 photos");
  // Both photos are done (the gradient may simply show nothing recognisable).
  await search.fill("");
  await expect(page.getByTestId("labelling-status")).toHaveCount(0, { timeout: 60_000 });

  // The labels are stored in the catalog: after a reload, with the models blocked, the photo is
  // still found and nothing is labelled again (no "unavailable" message).
  await page.context().route("**/models/**", (route) => route.fulfill({ status: 404, body: "" }));
  await page.reload();
  await expect(page.getByText("Opening catalog…")).toHaveCount(0, { timeout: 60_000 });
  await page.getByTestId("search").fill("person");
  await expect(count).toHaveText("1 photo");
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().click();
  await page.getByTestId("info-panel").getByRole("button", { name: "Metadata" }).click();
  await expect(page.getByTestId("content-labels")).toContainText("person");
  await expect(page.getByTestId("labelling-status")).toHaveCount(0);
});

test("without the label models the library says content search is unavailable", async ({ page }) => {
  await page.context().route("**/models/**", (route) => route.fulfill({ status: 404, body: "" }));
  await openApp(page);
  await importFiles(page, [JPEG_A]);
  await expect(page.getByTestId("labelling-status")).toContainText("Content search unavailable", { timeout: 60_000 });
  await expect(page.getByTestId("labelling-status")).toContainText("not available on this server");
});
