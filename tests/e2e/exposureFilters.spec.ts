import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PhotoMetadata } from "@/modules/catalog/types";
import { withJpegMetadata } from "@/modules/export/containers";
import { exifIfd } from "@/modules/export/metadata";
import { expect, test } from "./fixtures";
import { importFiles, JPEG_A, openApp } from "./helpers";

/** Copies of a test JPEG with their own lens and exposure in EXIF (written by the export code). */
function photosWithExposure(shots: Record<string, PhotoMetadata>): string[] {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "exposure-"));
  const jpeg = new Uint8Array(fs.readFileSync(JPEG_A));
  return Object.entries(shots).map(([name, metadata]) => {
    const exif = exifIfd({ metadata: { make: "TestCam", model: "Model Z", ...metadata }, width: 16, height: 16, software: "e2e", isSrgb: true }, "all");
    const file = path.join(dir, name);
    fs.writeFileSync(file, withJpegMetadata(jpeg, { exif }));
    return file;
  });
}

test("the filter bar filters by lens, ISO, aperture, shutter speed and focal length", async ({ page }) => {
  await openApp(page);
  await importFiles(
    page,
    photosWithExposure({
      "wide.jpg": { lens: "Wide 16-35mm", iso: 100, aperture: 8, shutter: 1 / 500, focalLength: 16 },
      "tele.jpg": { lens: "Tele 70-200mm", iso: 3200, aperture: 2.8, shutter: 1 / 60, focalLength: 200 },
      "night.jpg": { lens: "Wide 16-35mm", iso: 12800, aperture: 4, shutter: 2, focalLength: 24 },
    }),
  );
  const count = page.getByTestId("photo-count");
  const names = () =>
    page
      .getByTestId("photo-grid")
      .locator("[data-photo-id] img")
      .evaluateAll((imgs) => imgs.map((i) => (i as HTMLImageElement).alt).sort());
  await expect(count).toHaveText("3 photos");

  await page.getByRole("button", { name: "More filters" }).click();
  const lens = page.getByLabel("Lens", { exact: true });
  await expect(lens.locator("option")).toHaveText(["Any lens", "Tele 70-200mm", "Wide 16-35mm"]);
  await lens.selectOption("Wide 16-35mm");
  await expect.poll(names).toEqual(["night.jpg", "wide.jpg"]);
  await lens.selectOption("");

  // Ranges include their ends.
  await page.getByLabel("ISO from").fill("3200");
  await expect.poll(names).toEqual(["night.jpg", "tele.jpg"]);
  await page.getByLabel("ISO to").fill("3200");
  await expect.poll(names).toEqual(["tele.jpg"]);
  // A range is one filter, whichever of its ends are set.
  await expect(page.getByRole("button", { name: "Fewer filters (1)" })).toBeVisible();
  await page.getByLabel("ISO from").fill("");
  await page.getByLabel("ISO to").fill("");

  await page.getByLabel("Aperture from").fill("4");
  await expect.poll(names).toEqual(["night.jpg", "wide.jpg"]);
  await page.getByLabel("Aperture from").fill("");

  // Shutter speeds as photographers write them; a half-typed one filters nothing.
  const shutterFrom = page.getByLabel("Shutter from");
  await shutterFrom.fill("1/");
  await expect(count).toHaveText("3 photos");
  await shutterFrom.fill("1/60");
  await expect.poll(names).toEqual(["night.jpg", "tele.jpg"]);
  await page.getByLabel("Shutter to").fill("1/60");
  await expect.poll(names).toEqual(["tele.jpg"]);
  await page.getByLabel("Shutter to").fill('1"');
  await expect.poll(names).toEqual(["tele.jpg"]);
  await page.getByLabel("Shutter to").fill("");

  // Combined: shutter from 1/60 and focal length up to 50 mm.
  await page.getByLabel("Focal length to").fill("50");
  await expect.poll(names).toEqual(["night.jpg"]);
  await expect(page.getByRole("button", { name: "Fewer filters (2)" })).toBeVisible();

  // Clear filters empties every field, the typed shutter speed included.
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(count).toHaveText("3 photos");
  await expect(shutterFrom).toHaveValue("");
  await expect(page.getByLabel("Focal length to")).toHaveValue("");
  await expect(page.getByRole("button", { name: "Fewer filters" })).toBeVisible();
});
