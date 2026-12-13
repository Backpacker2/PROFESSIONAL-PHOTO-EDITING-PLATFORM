import Stripe from "stripe";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BILLING_REQUESTS, BillingError, billingDeps, checkoutRoute, portalRoute, webhookRoute, type BillingDeps } from "@/server/billing";
import { available, jwt, startLocalApi, type LocalApi } from "./postgrest";
import { startStripeStub, subscription, type StripeStub } from "./stripeStub";

/**
 * Billing on the server: the route handlers' logic with the real Stripe SDK (against a local
 * stand-in for the Stripe API, stripeStub.ts) and the real database through PostgREST with the
 * migrations, written with the service role as in production.
 */

const SECRET = "whsec_test_secret";
const ORIGIN = "https://app.example.test";

describe.skipIf(!available())("billing (PostgREST + Stripe stand-in)", () => {
  let api: LocalApi;
  let stripeApi: StripeStub;
  let deps: BillingDeps;
  const tokens = new Map<string, { id: string; email: string }>();
  let n = 0;
  let events = 0;

  beforeAll(async () => {
    [api, stripeApi] = await Promise.all([startLocalApi(), startStripeStub()]);
    api.sql("update public.plans set stripe_price_id = 'price_pro' where id = 'professional'");
    api.sql("update public.plans set stripe_price_id = 'price_premium' where id = 'premium'");
    deps = {
      stripe: new Stripe("sk_test_123", { host: "127.0.0.1", port: stripeApi.port, protocol: "http", maxNetworkRetries: 0 }),
      admin: api.clientWithToken(jwt({ role: "service_role" })),
      webhookSecret: SECRET,
      async verifyUser(token) {
        const user = tokens.get(token);
        if (!user) throw new BillingError("Sign in again to manage your plan.", 401);
        return user;
      },
    };
  }, 60_000);
  afterAll(async () => {
    await Promise.all([api?.stop(), stripeApi?.stop()]);
  });

  /** A new account and its access token. */
  function account(): { id: string; email: string; token: string } {
    const email = `buyer${++n}@example.test`;
    const id = api.createUser(email);
    const token = `token-${n}`;
    tokens.set(token, { id, email });
    return { id, email, token };
  }

  const post = (path: string, token: string | null, body?: unknown) =>
    new Request(`${ORIGIN}${path}`, {
      method: "POST",
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  async function event(type: string, object: Record<string, unknown>, secret = SECRET): Promise<Response> {
    const payload = JSON.stringify({ id: `evt_${++events}`, object: "event", type, data: { object } });
    const signature = await Stripe.webhooks.generateTestHeaderStringAsync({ payload, secret });
    return webhookRoute(new Request(`${ORIGIN}/api/billing/webhook`, { method: "POST", headers: { "stripe-signature": signature }, body: payload }), deps);
  }

  const row = (uid: string) =>
    api.sql(`select plan_id, status, stripe_customer_id, stripe_subscription_id, current_period_end is not null from public.subscriptions where user_id = '${uid}'`).trim();
  const planOf = async (uid: string) => ((await api.clientFor(uid).rpc("my_plan")).data as { id: string }).id;

  it("opens Checkout for a plan, with one Stripe customer per account", async () => {
    const buyer = account();
    const response = await checkoutRoute(post("/api/billing/checkout", buyer.token, { plan: "professional" }), deps);
    expect(response.status).toBe(200);
    expect(((await response.json()) as { url: string }).url).toMatch(/^https:\/\/checkout\.stripe\.test\/cs_/);
    const customer = stripeApi.requests.find((r) => r.path === "/v1/customers")!;
    expect(customer.params.get("email")).toBe(buyer.email);
    expect(customer.params.get("metadata[user_id]")).toBe(buyer.id);
    const session = stripeApi.requests.filter((r) => r.path === "/v1/checkout/sessions").at(-1)!.params;
    expect(Object.fromEntries(session)).toMatchObject({
      mode: "subscription",
      "line_items[0][price]": "price_pro",
      "line_items[0][quantity]": "1",
      client_reference_id: buyer.id,
      "metadata[user_id]": buyer.id,
      "subscription_data[metadata][user_id]": buyer.id,
      success_url: `${ORIGIN}/?billing=success`,
      cancel_url: `${ORIGIN}/?billing=cancelled`,
    });
    const customerId = session.get("customer")!;
    // The customer is remembered; the user stays on the free plan until Stripe reports a subscription.
    expect(row(buyer.id)).toBe(`free|none|${customerId}||f`);
    expect(await planOf(buyer.id)).toBe("free");
    const customers = stripeApi.requests.filter((r) => r.path === "/v1/customers").length;
    await checkoutRoute(post("/api/billing/checkout", buyer.token, { plan: "premium" }), deps);
    expect(stripeApi.requests.filter((r) => r.path === "/v1/customers")).toHaveLength(customers);
    expect(stripeApi.requests.filter((r) => r.path === "/v1/checkout/sessions").at(-1)!.params.get("customer")).toBe(customerId);
  });

  it("refuses what cannot be bought, unknown users, and a second subscription", async () => {
    const buyer = account();
    const status = async (request: Request) => (await checkoutRoute(request, deps)).status;
    expect(await status(post("/api/billing/checkout", buyer.token, { plan: "free" }))).toBe(400);
    expect(await status(post("/api/billing/checkout", buyer.token, { plan: "nope" }))).toBe(400);
    expect(await status(post("/api/billing/checkout", buyer.token, {}))).toBe(400);
    expect(await status(post("/api/billing/checkout", null, { plan: "professional" }))).toBe(401);
    expect(await status(post("/api/billing/checkout", "forged", { plan: "professional" }))).toBe(401);
    api.sql(`insert into public.subscriptions (user_id, plan_id, status, stripe_customer_id, stripe_subscription_id) values ('${buyer.id}', 'professional', 'active', 'cus_x${n}', 'sub_x${n}')`);
    stripeApi.subscriptions.set(`sub_x${n}`, subscription(`sub_x${n}`, { customer: `cus_x${n}`, status: "active", price: "price_pro", userId: buyer.id }));
    const refused = await checkoutRoute(post("/api/billing/checkout", buyer.token, { plan: "premium" }), deps);
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toMatch(/Manage subscription/);
    // Stripe decides: our row can lag behind (a webhook not delivered yet).
    stripeApi.subscriptions.set(`sub_x${n}`, subscription(`sub_x${n}`, { customer: `cus_x${n}`, status: "canceled", price: "price_pro", userId: buyer.id }));
    expect(await status(post("/api/billing/checkout", buyer.token, { plan: "premium" }))).toBe(200);
    stripeApi.subscriptions.set(`sub_x${n}`, subscription(`sub_x${n}`, { customer: `cus_x${n}`, status: "active", price: "price_pro", userId: buyer.id }));
    // Without the server's billing setup nothing is offered.
    expect((await checkoutRoute(post("/api/billing/checkout", buyer.token, { plan: "premium" }), null)).status).toBe(503);
    expect(billingDeps({ NODE_ENV: "test" })).toBeNull();
  });

  it("a signed subscription event sets the plan; the subscription is read again from Stripe", async () => {
    const buyer = account();
    stripeApi.subscriptions.set(`sub_${n}`, subscription(`sub_${n}`, { customer: `cus_${n}`, status: "active", price: "price_pro", userId: buyer.id }));
    const created = subscription(`sub_${n}`, { customer: `cus_${n}`, status: "incomplete", price: "price_pro", userId: buyer.id });
    expect((await event("customer.subscription.created", created)).status).toBe(200);
    // The event said "incomplete", Stripe says "active" now: the latest state wins.
    expect(row(buyer.id)).toBe(`professional|active|cus_${n}|sub_${n}|t`);
    expect(await planOf(buyer.id)).toBe("professional");
    // Cancelled at the end of the period: the free plan again.
    stripeApi.subscriptions.set(`sub_${n}`, subscription(`sub_${n}`, { customer: `cus_${n}`, status: "canceled", price: "price_pro", userId: buyer.id }));
    expect((await event("customer.subscription.deleted", created)).status).toBe(200);
    expect(row(buyer.id)).toBe(`professional|canceled|cus_${n}|sub_${n}|t`);
    expect(await planOf(buyer.id)).toBe("free");
  });

  it("rejects unsigned or wrongly signed events and changes nothing", async () => {
    const buyer = account();
    stripeApi.subscriptions.set(`sub_${n}`, subscription(`sub_${n}`, { customer: `cus_${n}`, status: "active", price: "price_pro", userId: buyer.id }));
    const object = subscription(`sub_${n}`, { customer: `cus_${n}`, status: "active", price: "price_pro", userId: buyer.id });
    expect((await event("customer.subscription.created", object, "whsec_wrong")).status).toBe(400);
    const unsigned = await webhookRoute(new Request(`${ORIGIN}/api/billing/webhook`, { method: "POST", body: JSON.stringify({ type: "customer.subscription.created" }) }), deps);
    expect(unsigned.status).toBe(400);
    expect(row(buyer.id)).toBe("");
  });

  it("checkout completion, customers without metadata, other subscriptions and unknown prices", async () => {
    const buyer = account();
    // Checkout created the customer (as startCheckout does); the subscription has no metadata.
    api.sql(`insert into public.subscriptions (user_id, plan_id, status, stripe_customer_id) values ('${buyer.id}', 'free', 'none', 'cus_b${n}')`);
    stripeApi.subscriptions.set(`sub_b${n}`, subscription(`sub_b${n}`, { customer: `cus_b${n}`, status: "trialing", price: "price_premium" }));
    expect((await event("checkout.session.completed", { id: "cs_1", object: "checkout.session", mode: "subscription", subscription: `sub_b${n}` })).status).toBe(200);
    expect(row(buyer.id)).toBe(`premium|trialing|cus_b${n}|sub_b${n}|t`);
    expect(await planOf(buyer.id)).toBe("premium");
    // An older subscription of the same customer ending does not end the one in force.
    stripeApi.subscriptions.set(`sub_old${n}`, subscription(`sub_old${n}`, { customer: `cus_b${n}`, status: "canceled", price: "price_pro" }));
    expect((await event("customer.subscription.deleted", { id: `sub_old${n}`, object: "subscription" })).status).toBe(200);
    expect(row(buyer.id)).toBe(`premium|trialing|cus_b${n}|sub_b${n}|t`);
    // A price no plan is sold through is an error (Stripe delivers the event again later).
    stripeApi.subscriptions.set(`sub_b${n}`, subscription(`sub_b${n}`, { customer: `cus_b${n}`, status: "active", price: "price_unknown" }));
    expect((await event("customer.subscription.updated", { id: `sub_b${n}`, object: "subscription" })).status).toBe(500);
    expect(row(buyer.id)).toBe(`premium|trialing|cus_b${n}|sub_b${n}|t`);
    // Events of other customers, and other event types, are acknowledged and ignored.
    stripeApi.subscriptions.set("sub_stranger", subscription("sub_stranger", { customer: "cus_stranger", status: "active", price: "price_pro" }));
    expect((await event("customer.subscription.created", { id: "sub_stranger", object: "subscription" })).status).toBe(200);
    expect((await event("invoice.paid", { id: "in_1", object: "invoice" })).status).toBe(200);
    expect((await event("checkout.session.completed", { id: "cs_2", object: "checkout.session", mode: "payment", subscription: null })).status).toBe(200);
    expect(api.sql("select count(*) from public.subscriptions where stripe_subscription_id = 'sub_stranger'").trim()).toBe("0");
  });

  it("refuses another subscription while one can still charge, and a new Checkout ends the open one", async () => {
    const buyer = account();
    const checkout = () => checkoutRoute(post("/api/billing/checkout", buyer.token, { plan: "professional" }), deps);
    expect((await checkout()).status).toBe(200);
    const first = stripeApi.requests.filter((r) => r.path === "/v1/checkout/sessions" && r.method === "POST").at(-1)!;
    const customer = first.params.get("customer")!;
    const firstSession = [...stripeApi.sessions.values()].filter((c) => c.customer === customer).at(-1)!;
    // A second Checkout (another tab, the back button) expires the first: only one can be paid.
    expect((await checkout()).status).toBe(200);
    expect(stripeApi.sessions.get(firstSession.id)!.status).toBe("expired");
    expect([...stripeApi.sessions.values()].filter((c) => c.customer === customer && c.status === "open")).toHaveLength(1);
    // Paid, but the webhook has not arrived: Stripe knows of the subscription, so no second one.
    stripeApi.subscriptions.set(`sub_q${n}`, subscription(`sub_q${n}`, { customer, status: "incomplete", price: "price_pro", userId: buyer.id }));
    expect((await checkout()).status).toBe(409);
    // A failed payment (past_due) is still a subscription: the user fixes it in the portal.
    stripeApi.subscriptions.set(`sub_q${n}`, subscription(`sub_q${n}`, { customer, status: "past_due", price: "price_pro", userId: buyer.id }));
    expect((await event("customer.subscription.updated", { id: `sub_q${n}`, object: "subscription" })).status).toBe(200);
    expect(row(buyer.id)).toBe(`professional|past_due|${customer}|sub_q${n}|t`);
    expect(await planOf(buyer.id)).toBe("free");
    expect((await checkout()).status).toBe(409);
    // Ended for good: a new subscription can be bought.
    stripeApi.subscriptions.set(`sub_q${n}`, subscription(`sub_q${n}`, { customer, status: "canceled", price: "price_pro", userId: buyer.id }));
    expect((await event("customer.subscription.deleted", { id: `sub_q${n}`, object: "subscription" })).status).toBe(200);
    expect((await checkout()).status).toBe(200);
  });

  it("deliveries that overlap leave Stripe's latest state; a deleted account is acknowledged", async () => {
    const buyer = account();
    const id = `sub_r${n}`;
    stripeApi.subscriptions.set(id, subscription(id, { customer: `cus_r${n}`, status: "active", price: "price_pro", userId: buyer.id }));
    // The subscription is cancelled right after this delivery read it (another delivery wrote meanwhile).
    stripeApi.afterRetrieve = (retrieved) => {
      if (retrieved !== id) return;
      stripeApi.afterRetrieve = undefined;
      stripeApi.subscriptions.set(id, subscription(id, { customer: `cus_r${n}`, status: "canceled", price: "price_pro", userId: buyer.id }));
    };
    expect((await event("customer.subscription.updated", { id, object: "subscription" })).status).toBe(200);
    expect(row(buyer.id)).toBe(`professional|canceled|cus_r${n}|${id}|t`);
    // The account was deleted (its row went with it): the event is acknowledged, nothing written.
    api.sql(`delete from auth.users where id = '${buyer.id}'`);
    stripeApi.subscriptions.set(id, subscription(id, { customer: `cus_r${n}`, status: "active", price: "price_pro", userId: buyer.id }));
    expect((await event("customer.subscription.updated", { id, object: "subscription" })).status).toBe(200);
    expect(row(buyer.id)).toBe("");
  });

  it("opens the Billing Portal for the account's customer", async () => {
    const buyer = account();
    expect((await portalRoute(post("/api/billing/portal", buyer.token), deps)).status).toBe(404);
    expect((await portalRoute(post("/api/billing/portal", null), deps)).status).toBe(401);
    api.sql(`insert into public.subscriptions (user_id, plan_id, status, stripe_customer_id) values ('${buyer.id}', 'professional', 'active', 'cus_p${n}')`);
    const response = await portalRoute(post("/api/billing/portal", buyer.token), deps);
    expect(((await response.json()) as { url: string }).url).toMatch(/^https:\/\/billing\.stripe\.test\/bps_/);
    expect(Object.fromEntries(stripeApi.requests.at(-1)!.params)).toEqual({ customer: `cus_p${n}`, return_url: `${ORIGIN}/` });
  });
  it("limits how often one account opens Checkout or the Portal; waiting lifts the limit", async () => {
    const buyer = account();
    const other = account();
    const before = stripeApi.requests.length;
    for (let i = 0; i < BILLING_REQUESTS; i++) {
      const route = i % 2 ? portalRoute(post("/api/billing/portal", buyer.token), deps) : checkoutRoute(post("/api/billing/checkout", buyer.token, { plan: "nope" }), deps);
      expect((await route).status).not.toBe(429);
    }
    const refused = await checkoutRoute(post("/api/billing/checkout", buyer.token, { plan: "professional" }), deps);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "Too many billing requests. Wait a few minutes and try again." });
    expect((await portalRoute(post("/api/billing/portal", buyer.token), deps)).status).toBe(429);
    // A refused request reaches Stripe no more than an unknown plan or a missing customer did.
    expect(stripeApi.requests.length).toBe(before);
    // Other accounts are not affected.
    expect((await portalRoute(post("/api/billing/portal", other.token), deps)).status).toBe(404);
    // Once the window has passed, requests are allowed again.
    api.sql(`update public.billing_requests set made_at = made_at - interval '11 minutes' where user_id = '${buyer.id}'`);
    expect((await portalRoute(post("/api/billing/portal", buyer.token), deps)).status).toBe(404);
  });

  it("users can neither read the request counts nor take a request", async () => {
    const buyer = account();
    const client = api.clientFor(buyer.id);
    expect((await client.from("billing_requests").select("*")).error).not.toBeNull();
    expect((await client.rpc("take_billing_request", { p_user: buyer.id, p_limit: 100, p_window: "1 minute" })).error).not.toBeNull();
  });
});
