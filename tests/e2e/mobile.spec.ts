import { expect, test } from "@playwright/test";
import { importFiles, JPEG_A, JPEG_B, openApp } from "./helpers";

test("mobile: import, edit in a slide-up panel and swipe between photos", async ({ page }) => {
  await openApp(page);
  await expect(page.getByTestId("mobile-shell")).toBeVisible();
  await importFiles(page, [JPEG_A, JPEG_B], page.getByTestId("tab-import"));
  await expect(page.getByTestId("photo-count")).toHaveText("2 photos");

  await page.locator("[data-photo-id]").first().tap();
  await page.getByTestId("tab-edit").tap();
  await expect(page.getByTestId("develop-canvas")).toBeVisible({ timeout: 60_000 });
  const header = page.locator("header");
  const first = await header.innerText();

  await page.getByTestId("tab-adjust").tap();
  await expect(page.getByTestId("mobile-sheet")).toBeVisible();
  await expect(page.getByTestId("develop-panel")).toBeVisible();
  await page.getByTestId("tab-adjust").tap();
  await expect(page.getByTestId("mobile-sheet")).toHaveCount(0);

  // One-finger swipe to the left shows the next photo.
  const box = (await page.getByTestId("viewport").boundingBox())!;
  const cdp = await page.context().newCDPSession(page);
  const y = box.y + box.height / 2;
  const startX = box.x + box.width - 40;
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: startX, y }] });
  for (let i = 1; i <= 8; i++) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: startX - i * 30, y }] });
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect(header).not.toHaveText(first);
});
