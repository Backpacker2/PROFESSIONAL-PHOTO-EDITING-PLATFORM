import { expect, guardCsp, test } from "./fixtures";
import type { BrowserContext, Page } from "@playwright/test";
import { available, jwt, startLocalApi, type LocalApi } from "../../supabase/tests/postgrest";
import { JPEG_A, importFiles, openApp } from "./helpers";

/**
 * Cloud sync in the app, with two browser contexts as two devices of one account. The build's
 * cloud project (E2E_CLOUD_URL, see playwright.config.ts) is answered here: its database API by
 * a real PostgREST on PostgreSQL with the migrations (supabase/tests/postgrest.ts), its file
 * storage by the stand-in there (storageStub.ts), its sign-in by this test, which hands out
 * tokens the API accepts. Skipped without those binaries.
 */

const CLOUD = process.env.E2E_CLOUD_URL ?? "http://cloud.e2e.test";
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "*",
  "access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS",
  "access-control-expose-headers": "content-range",
};

test.skip(!available(), "needs PostgreSQL and PostgREST (see supabase/README.md)");

let api: LocalApi;
test.beforeAll(async () => {
  api = await startLocalApi();
});
test.afterAll(async () => {
  await api?.stop();
});

interface Account {
  uid: string;
  email: string;
  password: string;
}

/** Serves the cloud project for one device: sign-in for the accounts, and the database API. */
async function connect(context: BrowserContext, ...accounts: Account[]): Promise<void> {
  guardCsp(context);
  await context.route(`${CLOUD}/**`, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    const url = new URL(request.url());
    if (url.pathname.startsWith("/rest/v1/")) {
      const response = await route.fetch({ url: `${api.url}${url.pathname.slice("/rest/v1".length)}${url.search}` });
      return route.fulfill({ response, headers: { ...response.headers(), ...CORS } });
    }
    if (url.pathname.startsWith("/storage/v1/")) {
      const body = request.postDataBuffer();
      const response = await api.storage(new Request(url, { method: request.method(), headers: await request.allHeaders(), body: body && request.method() !== "GET" ? new Uint8Array(body) : undefined }));
      return route.fulfill({ status: response.status, headers: { ...Object.fromEntries(response.headers), ...CORS }, body: Buffer.from(await response.arrayBuffer()) });
    }
    if (url.pathname === "/auth/v1/token" && url.searchParams.get("grant_type") === "password") {
      const body = request.postDataJSON() as { email: string; password: string };
      const account = accounts.find((a) => a.email === body.email && a.password === body.password);
      if (!account) {
        return route.fulfill({
          status: 400,
          headers: CORS,
          json: { code: 400, error_code: "invalid_credentials", msg: "Invalid login credentials" },
        });
      }
      const now = Math.floor(Date.now() / 1000);
      const { uid, email } = account;
      const user = { id: uid, aud: "authenticated", role: "authenticated", email, app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() };
      return route.fulfill({
        headers: CORS,
        json: {
          access_token: jwt({ role: "authenticated", sub: uid }),
          token_type: "bearer",
          expires_in: 3600,
          expires_at: now + 3600,
          refresh_token: "e2e-refresh",
          user,
        },
      });
    }
    if (url.pathname === "/auth/v1/logout") return route.fulfill({ status: 204, headers: CORS });
    return route.fulfill({ status: 404, headers: CORS, json: { msg: `not served in this test: ${url.pathname}` } });
  });
}

async function signIn(page: Page, email: string, password: string): Promise<void> {
  await page.getByTestId("open-cloud").click();
  const dialog = page.getByRole("dialog", { name: "Cloud sync" });
  await dialog.getByLabel("Email").fill(email);
  await dialog.getByLabel("Password").fill(password);
  await dialog.getByRole("button", { name: "Sign in" }).click();
  await expect(dialog.getByText(`Signed in as ${email}`)).toBeVisible();
}

async function syncNow(page: Page): Promise<void> {
  const dialog = page.getByRole("dialog", { name: "Cloud sync" });
  await expect(dialog.getByTestId("sync-now")).toHaveText("Sync now", { timeout: 30_000 });
  await dialog.getByTestId("sync-now").click();
  await expect(dialog.getByTestId("sync-now")).toHaveText("Sync now", { timeout: 30_000 });
}

test("syncs a catalog between two devices of one account", async ({ browser }) => {
  const email = "owner@example.test";
  const password = "correct horse";
  const uid = api.createUser(email);
  const owner = { uid, email, password };
  // The owner's plan stores original files.
  api.sql(`insert into public.subscriptions (user_id, plan_id, status) values ('${uid}', 'professional', 'active')`);
  const other = { uid: api.createUser("other@example.test"), email: "other@example.test", password: "another secret" };

  // Device A: a rated photo, then a wrong password, then signing in (which syncs).
  const a = await browser.newContext();
  await connect(a, owner, other);
  const pageA = await a.newPage();
  await openApp(pageA);
  await importFiles(pageA, [JPEG_A]);
  await pageA.getByTestId("photo-grid").locator("[data-photo-id]").first().click();
  await pageA.keyboard.press("4");
  await pageA.getByTestId("open-cloud").click();
  const dialogA = pageA.getByRole("dialog", { name: "Cloud sync" });
  await dialogA.getByLabel("Email").fill(email);
  await dialogA.getByLabel("Password").fill("wrong password");
  await dialogA.getByRole("button", { name: "Sign in" }).click();
  await expect(dialogA.getByRole("alert")).toContainText("Invalid login credentials");
  await dialogA.getByLabel("Password").fill(password);
  await dialogA.getByRole("button", { name: "Sign in" }).click();
  await expect(dialogA.getByTestId("sync-summary")).toContainText("sent to the cloud", { timeout: 30_000 });
  await expect(dialogA.getByTestId("sync-summary")).toContainText("1 photo preview sent to the cloud");
  await expect(dialogA.getByTestId("sync-summary")).toContainText("1 original file sent to the cloud");
  expect(api.sql("select count(*) from public.photos").trim()).toBe("1");
  expect(api.sql("select count(*) from storage.objects where bucket_id = 'previews'").trim()).toBe("2");

  // Device B: signs in and receives the photo record with its rating.
  const b = await browser.newContext();
  await connect(b, owner);
  const pageB = await b.newPage();
  await openApp(pageB);
  await signIn(pageB, email, password);
  await expect(pageB.getByRole("dialog", { name: "Cloud sync" }).getByTestId("sync-summary")).toContainText("received", { timeout: 30_000 });
  await expect(pageB.getByRole("dialog", { name: "Cloud sync" }).getByTestId("sync-summary")).toContainText("1 photo preview received");
  await pageB.keyboard.press("Escape");
  const tilesB = pageB.getByTestId("photo-grid").locator("[data-photo-id]");
  await expect(tilesB).toHaveCount(1);
  // The photo shows on B with A's preview, although B does not have the image file.
  const thumbnailB = tilesB.first().locator("img");
  await expect(thumbnailB).toHaveAttribute("src", /^blob:/);
  await expect.poll(() => thumbnailB.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBeGreaterThan(0);
  await pageB.getByLabel("Minimum rating").selectOption("4");
  await expect(tilesB).toHaveCount(1);
  await pageB.getByRole("button", { name: "Clear filters" }).click();

  // B flags it as a pick; A sees that after its next sync, without reloading.
  await tilesB.first().click();
  await pageB.keyboard.press("p");
  await pageB.getByTestId("open-cloud").click();
  await syncNow(pageB);
  await expect(pageB.getByTestId("sync-summary")).toContainText("1 record sent to the cloud");
  await syncNow(pageA);
  // Merged when A's on-device labelling (which runs after import) changed the photo since.
  await expect(dialogA.getByTestId("sync-summary")).toContainText(/1 record (received|merged)/);
  await pageA.keyboard.press("Escape");
  await pageA.getByLabel("Flag").selectOption("pick");
  await expect(pageA.getByTestId("photo-grid").locator("[data-photo-id]")).toHaveCount(1);

  // One tab of a browser syncs at a time.
  const otherTab = await a.newPage();
  await openApp(otherTab);
  await otherTab.evaluate(() => {
    void navigator.locks.request("photo-editing-platform/sync", () => new Promise<void>((resolve) => ((window as unknown as { release(): void }).release = resolve)));
  });
  await pageA.getByTestId("open-cloud").click();
  await pageA.getByTestId("sync-now").click();
  await expect(dialogA.getByRole("status")).toContainText("Another tab is syncing");
  await otherTab.evaluate(() => (window as unknown as { release(): void }).release());
  await syncNow(pageA);
  await expect(dialogA.getByRole("alert")).toHaveCount(0);
  await pageA.keyboard.press("Escape");

  // The sign-in is kept across a reload; signing out ends it.
  await pageA.reload();
  await expect(pageA.getByTestId("open-cloud")).toHaveAttribute("aria-label", /Signed in|Last sync/);
  await pageA.getByTestId("open-cloud").click();
  await pageA.getByRole("button", { name: "Sign out" }).click();
  await expect(pageA.getByRole("dialog", { name: "Cloud sync" }).getByLabel("Email")).toBeVisible();

  // Another account on this device: the catalog stays tied to the first one until the user
  // chooses otherwise, and then nothing is deleted on either side.
  await dialogA.getByLabel("Email").fill(other.email);
  await dialogA.getByLabel("Password").fill(other.password);
  await dialogA.getByRole("button", { name: "Sign in" }).click();
  const mismatch = dialogA.getByTestId("sync-mismatch");
  await expect(mismatch).toContainText(`This catalog syncs with ${email}`);
  expect(api.sql(`select count(*) from public.photos where user_id = '${other.uid}'`).trim()).toBe("0");
  await mismatch.getByRole("button", { name: `Sync with ${other.email} from now on` }).click();
  await expect(dialogA.getByTestId("sync-summary")).toContainText("sent to the cloud", { timeout: 30_000 });
  await expect(dialogA.getByTestId("sync-summary")).not.toContainText("deleted");
  expect(api.sql(`select count(*) from public.photos where user_id = '${other.uid}'`).trim()).toBe("1");
  expect(api.sql(`select count(*) from public.photos where user_id = '${uid}'`).trim()).toBe("1");

  // B opens the photo in Develop: its original comes from the cloud and develops here.
  await pageB.keyboard.press("Escape");
  await tilesB.first().dblclick();
  await expect(pageB.getByTestId("develop-canvas")).toBeVisible({ timeout: 30_000 });
  await expect(pageB.getByTestId("viewport")).not.toContainText("missing");
  await a.close();
  await b.close();
});

test("export presets made on two devices are all kept", async ({ browser }) => {
  const email = "presets@example.test";
  const account = { uid: api.createUser(email), email, password: "preset secret" };
  const device = async () => {
    const context = await browser.newContext();
    await connect(context, account);
    const page = await context.newPage();
    await openApp(page);
    await importFiles(page, [JPEG_A]);
    return page;
  };
  const exportDialog = (page: Page) => page.getByRole("dialog", { name: /^Export/ });
  const openExport = async (page: Page) => {
    await page.getByTestId("photo-grid").locator("[data-photo-id]").first().click();
    await page.keyboard.press("Control+Shift+E");
    await expect(exportDialog(page)).toBeVisible();
  };
  // The user's own presets are the ones that can be deleted.
  const userPresets = async (page: Page) => {
    await openExport(page);
    const labels = await exportDialog(page).getByRole("button", { name: /^Delete preset / }).evaluateAll((buttons) => buttons.map((b) => b.getAttribute("aria-label")));
    await page.keyboard.press("Escape");
    await expect(exportDialog(page)).toBeHidden();
    return labels.map((label) => label?.replace(/^Delete preset /, "")).sort();
  };
  const savePreset = async (page: Page, name: string) => {
    await openExport(page);
    page.once("dialog", (d) => void d.accept(name));
    await exportDialog(page).getByRole("button", { name: "Save as preset" }).click();
    await expect(exportDialog(page).getByRole("button", { name, exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
  };
  const sync = async (page: Page) => {
    await page.getByTestId("open-cloud").click();
    await syncNow(page);
    await page.keyboard.press("Escape");
  };
  const signedIn = async (page: Page) => {
    await signIn(page, email, account.password);
    await expect(page.getByTestId("sync-summary")).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press("Escape");
  };

  // A has its export presets loaded before B's preset reaches it.
  const pageA = await device();
  expect(await userPresets(pageA)).toEqual([]);
  await signedIn(pageA);
  const pageB = await device();
  await signedIn(pageB);
  await savePreset(pageB, "From B");
  await sync(pageB);

  // A's sync shows B's preset without a reload, and saving one of A's own keeps it.
  await sync(pageA);
  expect(await userPresets(pageA)).toEqual(["From B"]);
  await savePreset(pageA, "From A");
  await sync(pageA);
  await sync(pageB);
  expect(await userPresets(pageB)).toEqual(["From A", "From B"]);
  expect(api.sql(`select jsonb_array_length(value) from public.user_settings where user_id = '${account.uid}' and key = 'export.presets'`).trim()).toBe("2");

  // A second tab of A syncs B's next preset; the first tab, which still lists the old presets,
  // then saves one: the stored list is built on, so B's preset is not dropped (and deleted everywhere).
  await savePreset(pageB, "From B 2");
  await sync(pageB);
  const secondTab = await pageA.context().newPage();
  await openApp(secondTab);
  await sync(secondTab);
  await savePreset(pageA, "From A 2");
  await sync(pageA);
  await sync(pageB);
  expect(await userPresets(pageB)).toEqual(["From A", "From A 2", "From B", "From B 2"]);
  await pageA.context().close();
  await pageB.context().close();
});

test("shows the plan, buys one through the server's Checkout route and returns to it", async ({ browser }) => {
  api.sql("update public.plans set stripe_price_id = 'price_pro' where id = 'professional'");
  api.sql("update public.plans set stripe_price_id = 'price_premium' where id = 'premium'");
  const buyer = { uid: api.createUser("buyer@example.test"), email: "buyer@example.test", password: "plan buyer" };
  const context = await browser.newContext();
  await connect(context, buyer);
  const page = await context.newPage();
  await openApp(page);
  await signIn(page, buyer.email, buyer.password);
  const plan = page.getByTestId("plan");
  await expect(plan).toContainText("Plan: Free — 500 photos in the cloud, no original files");
  await expect(plan).toContainText("Professional: unlimited photos in the cloud, 200 GB of original files, cloud AI");

  // This test server has no Stripe keys: its real billing route says so.
  await plan.getByRole("button", { name: "Upgrade to Professional" }).click();
  await expect(plan.getByRole("alert")).toHaveText("Billing is not set up on this server.");
  // Reading the plan again (after a sync) keeps the message.
  await syncNow(page);
  await expect(plan.getByRole("alert")).toHaveText("Billing is not set up on this server.");

  // With billing set up, the route answers with Stripe's Checkout page, where the app goes.
  let asked: { authorization: string | undefined; body: unknown } | null = null;
  await page.route("**/api/billing/checkout", async (route) => {
    asked = { authorization: route.request().headers()["authorization"], body: route.request().postDataJSON() };
    await route.fulfill({ json: { url: `${CLOUD}/stripe-checkout` } });
  });
  await page.route(`${CLOUD}/stripe-checkout`, (route) => route.fulfill({ contentType: "text/html", body: "<h1>Stripe Checkout</h1>" }));
  await plan.getByRole("button", { name: "Upgrade to Premium" }).click();
  await expect(page.getByRole("heading", { name: "Stripe Checkout" })).toBeVisible();
  expect(asked).toEqual({ authorization: expect.stringMatching(/^Bearer ey/), body: { plan: "premium" } });

  // Stripe's webhook recorded the subscription; Checkout sends the user back.
  api.sql(
    `insert into public.subscriptions (user_id, plan_id, status, stripe_customer_id, stripe_subscription_id, current_period_end)
     values ('${buyer.uid}', 'premium', 'active', 'cus_e2e', 'sub_e2e', now() + interval '30 days')`,
  );
  await page.goto("/?billing=success");
  const dialog = page.getByRole("dialog", { name: "Cloud sync" });
  await expect(dialog.getByTestId("plan")).toContainText("Plan: Premium — unlimited photos in the cloud, 2 TB of original files, cloud AI");
  await expect(dialog.getByTestId("plan").getByRole("status")).toContainText("Your plan changes as soon as Stripe confirms");
  await expect(dialog.getByRole("button", { name: "Manage subscription" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: /Upgrade to/ })).toHaveCount(0);
  expect(new URL(page.url()).search).toBe("");

  // A renewal payment fails: the plan in force is Free, but the subscription is managed, not bought again.
  api.sql(`update public.subscriptions set status = 'past_due' where user_id = '${buyer.uid}'`);
  await syncNow(page);
  await expect(dialog.getByTestId("plan")).toContainText("Plan: Free");
  await expect(dialog.getByTestId("plan").getByRole("alert")).toContainText("The last payment for your subscription failed");
  await expect(dialog.getByRole("button", { name: "Manage subscription" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: /Upgrade to/ })).toHaveCount(0);
  await context.close();
});
