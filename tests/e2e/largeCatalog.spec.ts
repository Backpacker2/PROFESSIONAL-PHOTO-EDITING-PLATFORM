import { expect, test } from "./fixtures";
import type { Page } from "@playwright/test";
import { importFiles, JPEG_A, openApp } from "./helpers";

/**
 * A catalog of 20,000 photos stays responsive: the grid, the list view and the filmstrip render
 * only what is near the visible part, and nothing blocks the page for long. The photos are copies
 * of one imported photo's catalog record, written straight into the catalog database (with a tiny
 * thumbnail each: real thumbnails for 20,000 photos would exceed the test browser's storage).
 * Before windowing the list view and the filmstrip, switching to the list took 5.5 s and
 * clearing a search 4.6 s here; now each takes about 0.1 s.
 */
const COPIES = 20_000;
const TOTAL = COPIES + 1;

async function seed(page: Page, copies: number): Promise<void> {
  await page.evaluate(async (n) => {
    const db: IDBDatabase = await new Promise((resolve, reject) => {
      const request = indexedDB.open("photo-editing-platform");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const read = <T,>(store: string, query?: string) =>
      new Promise<T>((resolve, reject) => {
        const s = db.transaction(store).objectStore(store);
        const request = query === undefined ? s.getAll() : s.get(query);
        request.onsuccess = () => resolve(request.result as T);
        request.onerror = () => reject(request.error);
      });
    const [photo] = await read<Record<string, unknown>[]>("photos");
    const previews = await read<Record<string, unknown>>("previews", photo.id as string);
    const canvas = new OffscreenCanvas(48, 32);
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#678";
    ctx.fillRect(0, 0, 48, 32);
    const tiny = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.5 });
    const tx = db.transaction(["photos", "previews"], "readwrite");
    for (let i = 0; i < n; i++) {
      const id = `copy-${i}`;
      tx.objectStore("photos").put({ ...photo, id, fileName: `IMG_${i}.jpg`, hash: `copy-${i}`, importedAt: (photo.importedAt as number) - i * 1000 });
      tx.objectStore("previews").put({ ...previews, photoId: id, thumbnail: tiny, preview: tiny });
    }
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
    db.close();
  }, copies);
}

/** Runs `action`, then reports how long it took until two frames later and the longest task. */
async function measure(page: Page, action: () => Promise<unknown>): Promise<{ ms: number; longestTask: number }> {
  await page.evaluate(() => {
    const w = window as unknown as { longest: number; observer?: PerformanceObserver };
    w.longest = 0;
    w.observer?.disconnect();
    w.observer = new PerformanceObserver((list) => list.getEntries().forEach((e) => (w.longest = Math.max(w.longest, e.duration))));
    w.observer.observe({ type: "longtask" });
  });
  const start = Date.now();
  await action();
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const ms = Date.now() - start;
  return { ms, longestTask: await page.evaluate(() => (window as unknown as { longest: number }).longest) };
}

test("a 20,000-photo catalog: grid, list and filmstrip render only what is visible and stay fast", async ({ page }) => {
  test.setTimeout(240_000);
  await openApp(page);
  await importFiles(page, [JPEG_A]);
  await expect(page.getByTestId("labelling-status")).toHaveCount(0, { timeout: 60_000 });
  await seed(page, COPIES);
  await page.reload();
  const count = page.getByTestId("photo-count");
  await expect(count).toHaveText(`${TOTAL} photos`, { timeout: 60_000 });

  // Only what is near the visible part is in the page.
  const grid = page.getByTestId("photo-grid");
  await expect(grid.locator("[data-photo-id]").first()).toBeVisible();
  expect(await grid.locator("[data-photo-id]").count()).toBeLessThan(300);
  expect(await page.getByTestId("filmstrip").locator("[data-photo-id]").count()).toBeLessThan(60);

  const timings: Record<string, { ms: number; longestTask: number }> = {};
  timings.scroll = await measure(page, async () => {
    for (let i = 1; i <= 10; i++) await grid.evaluate((el, f) => (el.scrollTop = el.scrollHeight * f), i / 10);
  });
  // Scrolled to the end, the last row of tiles is in the page.
  const reachesEnd = await grid.evaluate((el) => {
    const tiles = [...el.querySelectorAll<HTMLElement>("[data-photo-id]")].map((t) => t.closest<HTMLElement>(".absolute")!);
    return Math.max(...tiles.map((t) => t.offsetTop + t.offsetHeight)) >= el.scrollHeight - 40;
  });
  expect(reachesEnd).toBe(true);

  await grid.locator("[data-photo-id]").first().click();
  // The filmstrip stays where the user scrolled it when the catalog changes (here: a rating),
  // and brings the active photo back into view when the active photo changes.
  const strip = page.getByTestId("filmstrip");
  await strip.evaluate((el) => (el.scrollLeft = el.scrollWidth / 2));
  const scrolled = await strip.evaluate((el) => el.scrollLeft);
  await page.keyboard.press("2");
  await expect(grid.getByRole("gridcell", { selected: true }).getByLabel("2 stars")).toHaveCount(1);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  expect(await strip.evaluate((el) => el.scrollLeft)).toBe(scrolled);
  await page.keyboard.press("ArrowRight");
  await expect(strip.locator('[aria-selected="true"]')).toBeInViewport();
  expect(await strip.evaluate((el) => el.scrollLeft)).not.toBe(scrolled);

  timings.selectAll = await measure(page, () => page.keyboard.press("Control+A"));
  await expect(page.getByTestId("filmstrip").locator('[aria-selected="true"]').first()).toBeVisible();

  timings.list = await measure(page, () => page.getByRole("radio", { name: "List" }).click());
  const list = page.getByTestId("photo-list");
  expect(await list.locator("[data-photo-id]").count()).toBeLessThan(100);
  await list.evaluate((el) => (el.scrollTop = el.scrollHeight));
  // Scrolled to the end, the last row is a photo (no space left for rows not rendered).
  await expect(list.locator("tbody tr").last()).toHaveAttribute("data-photo-id");
  await expect(list.locator("tbody tr").last()).toBeInViewport();
  timings.grid = await measure(page, () => page.getByRole("radio", { name: "Grid" }).click());

  timings.search = await measure(page, () => page.getByTestId("search").fill("IMG_19999"));
  await expect(count).toHaveText("1 photo");
  timings.clearSearch = await measure(page, () => page.getByTestId("search").fill(""));
  await expect(count).toHaveText(`${TOTAL} photos`);

  console.log(JSON.stringify(timings));
  // Generous limits for a loaded test machine; before windowing these took seconds.
  for (const [name, t] of Object.entries(timings)) {
    expect(t.longestTask, name).toBeLessThan(1000);
    expect(t.ms, name).toBeLessThan(3000);
  }
});
