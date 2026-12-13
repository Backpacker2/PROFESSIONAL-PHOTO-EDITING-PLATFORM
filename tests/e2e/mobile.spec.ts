import { expect, test } from "./fixtures";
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

test("mobile: two fingers pinch-zoom the photo around the point between them", async ({ page }) => {
  await openApp(page);
  await importFiles(page, [JPEG_A], page.getByTestId("tab-import"));
  await page.locator("[data-photo-id]").first().tap();
  await page.getByTestId("tab-edit").tap();
  const canvas = page.getByTestId("develop-canvas");
  await expect(canvas).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("zoom-level")).toHaveText("Fit");
  // The preview uses the full width of the phone.
  const viewport = (await page.getByTestId("viewport").boundingBox())!;
  expect(viewport.width).toBeCloseTo(page.viewportSize()!.width, 0);
  const before = (await canvas.boundingBox())!;

  // Spread two fingers from 60 px to 240 px apart, a little left of the photo's centre.
  const cx = before.x + before.width * 0.4;
  const cy = before.y + before.height * 0.5;
  const cdp = await page.context().newCDPSession(page);
  const fingers = (half: number) => [
    { x: cx - half, y: cy, id: 1 },
    { x: cx + half, y: cy, id: 2 },
  ];
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: fingers(30) });
  for (let half = 40; half <= 120; half += 10) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: fingers(half) });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });

  // The fingers moved 4× apart, so the photo is shown 4× larger …
  await expect(page.getByTestId("zoom-level")).not.toHaveText("Fit");
  const after = (await canvas.boundingBox())!;
  expect(after.width / before.width).toBeCloseTo(4, 1);
  // … and the point of the photo between the fingers stayed under them.
  expect((cx - after.x) / after.width).toBeCloseTo((cx - before.x) / before.width, 2);
  expect((cy - after.y) / after.height).toBeCloseTo((cy - before.y) / before.height, 2);
});
