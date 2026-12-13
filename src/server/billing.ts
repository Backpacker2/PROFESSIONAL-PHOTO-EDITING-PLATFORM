import Stripe from "stripe";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * Paid plans through Stripe, on the server (the route handlers in src/app/api/billing). The
 * browser asks for a Checkout page to subscribe to a plan, or for the Billing Portal to change
 * or cancel; Stripe tells the server what happened through a signed webhook, and the server
 * writes the user's row in `public.subscriptions` with the service role (users cannot write it,
 * see the migrations). The plan in force follows that row (`public.plan_of`).
 *
 * Plans are rows of `public.plans`; a plan is sold through the Stripe price in its
 * `stripe_price_id`.
 */

export interface BillingUser {
  id: string;
  email: string;
}

export interface BillingDeps {
  stripe: Stripe;
  /** Supabase with the service role (bypasses RLS: server only). */
  admin: SupabaseClient;
  webhookSecret: string;
  /** The signed-in user a request's access token belongs to; throws if it is not valid. */
  verifyUser(accessToken: string): Promise<BillingUser>;
  /** Where Stripe sends the user back to (the app's address). */
  appUrl?: string;
}

export class BillingError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Subscription states in which the plan is in force (as in public.plan_of). */
const IN_FORCE = new Set(["active", "trialing"]);
/**
 * Subscription states that are over for good. Any other (past_due, unpaid, incomplete, paused…)
 * can still charge or become active again, so the user manages it instead of buying another.
 */
export const ENDED = new Set(["canceled", "incomplete_expired"]);
/**
 * How often one account may open Checkout or the Billing Portal (each costs several Stripe API
 * calls): at most BILLING_REQUESTS times in BILLING_WINDOW, counted in the database
 * (public.take_billing_request) so that the limit holds across server instances.
 */
export const BILLING_REQUESTS = 10;
const BILLING_WINDOW = "10 minutes";
/** Postgres' foreign-key violation: the user was deleted. */
const FOREIGN_KEY_VIOLATION = "23503";

/** The server's billing setup from its environment, or null when billing is not set up. */
export function billingDeps(env: NodeJS.ProcessEnv = process.env): BillingDeps | null {
  const { STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, SUPABASE_SERVICE_ROLE_KEY, NEXT_PUBLIC_SUPABASE_URL, APP_URL } = env;
  if (!STRIPE_SECRET_KEY || !STRIPE_WEBHOOK_SECRET || !SUPABASE_SERVICE_ROLE_KEY || !NEXT_PUBLIC_SUPABASE_URL) return null;
  const admin = createClient(NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  return {
    stripe: new Stripe(STRIPE_SECRET_KEY),
    admin,
    webhookSecret: STRIPE_WEBHOOK_SECRET,
    appUrl: APP_URL || undefined,
    async verifyUser(token) {
      const { data, error } = await admin.auth.getUser(token);
      if (error || !data.user) throw new BillingError("Sign in again to manage your plan.", 401);
      return { id: data.user.id, email: data.user.email ?? "" };
    },
  };
}

interface SubscriptionRow {
  user_id: string;
  plan_id: string;
  status: string;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
}

async function subscriptionOf(admin: SupabaseClient, userId: string): Promise<SubscriptionRow | null> {
  const { data, error } = await admin
    .from("subscriptions")
    .select("user_id, plan_id, status, stripe_customer_id, stripe_subscription_id")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error(`Reading the subscription: ${error.message}`);
  return data as SubscriptionRow | null;
}

/** The user's Stripe customer, created (and remembered) the first time. */
async function customerFor(deps: BillingDeps, user: BillingUser, row: SubscriptionRow | null): Promise<string> {
  if (row?.stripe_customer_id) return row.stripe_customer_id;
  const customer = await deps.stripe.customers.create({ email: user.email || undefined, metadata: { user_id: user.id } });
  // Without a subscription yet the user stays on the free plan (status "none" is not in force).
  const { error } = row
    ? await deps.admin.from("subscriptions").update({ stripe_customer_id: customer.id }).eq("user_id", user.id)
    : await deps.admin.from("subscriptions").insert({ user_id: user.id, plan_id: "free", status: "none", stripe_customer_id: customer.id });
  if (error) throw new Error(`Saving the customer: ${error.message}`);
  return customer.id;
}

/** A Stripe Checkout page that subscribes the user to `planId`; returns its address. */
export async function startCheckout(deps: BillingDeps, user: BillingUser, planId: string, origin: string): Promise<string> {
  const { data: plan, error } = await deps.admin.from("plans").select("id, stripe_price_id").eq("id", planId).maybeSingle();
  if (error) throw new Error(`Reading the plan: ${error.message}`);
  if (!plan?.stripe_price_id) throw new BillingError("This plan cannot be bought.", 400);
  const row = await subscriptionOf(deps.admin, user.id);
  // One subscription per account: changing it goes through the portal (Stripe prorates there).
  // Stripe decides, not our row (which can lag behind its webhooks): any subscription that is
  // not over, also one whose payment failed, can still charge.
  const taken = new BillingError("You already have a subscription. Change or cancel it under Manage subscription.", 409);
  const customer = await customerFor(deps, user, row);
  for await (const sub of deps.stripe.subscriptions.list({ customer, status: "all", limit: 100 })) {
    if (!ENDED.has(sub.status)) throw taken;
  }
  // A Checkout page opened before (another tab, or the back button) can no longer be paid.
  for await (const open of deps.stripe.checkout.sessions.list({ customer, status: "open", limit: 100 })) {
    await deps.stripe.checkout.sessions.expire(open.id);
  }
  const base = deps.appUrl ?? origin;
  const session = await deps.stripe.checkout.sessions.create({
    mode: "subscription",
    customer,
    line_items: [{ price: plan.stripe_price_id as string, quantity: 1 }],
    client_reference_id: user.id,
    metadata: { user_id: user.id },
    subscription_data: { metadata: { user_id: user.id } },
    success_url: `${base}/?billing=success`,
    cancel_url: `${base}/?billing=cancelled`,
  });
  if (!session.url) throw new Error("Stripe returned no checkout page.");
  return session.url;
}

/** The Stripe Billing Portal for the user's subscription; returns its address. */
export async function openPortal(deps: BillingDeps, user: BillingUser, origin: string): Promise<string> {
  const row = await subscriptionOf(deps.admin, user.id);
  if (!row?.stripe_customer_id) throw new BillingError("There is no subscription to manage yet.", 404);
  const session = await deps.stripe.billingPortal.sessions.create({ customer: row.stripe_customer_id, return_url: `${deps.appUrl ?? origin}/` });
  return session.url;
}

const SUBSCRIPTION_EVENTS = new Set(["customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted"]);

/**
 * Applies a signed Stripe event. The subscription is read again from Stripe, so events that
 * arrive late or out of order still leave its latest state. Throws BillingError(400) for a bad
 * signature; other errors make Stripe deliver the event again later.
 */
export async function handleWebhook(deps: BillingDeps, payload: string, signature: string | null): Promise<void> {
  let event: Stripe.Event;
  try {
    event = await deps.stripe.webhooks.constructEventAsync(payload, signature ?? "", deps.webhookSecret);
  } catch {
    throw new BillingError("Invalid signature.", 400);
  }
  let subscriptionId: string | null = null;
  if (SUBSCRIPTION_EVENTS.has(event.type)) subscriptionId = (event.data.object as Stripe.Subscription).id;
  else if (event.type === "checkout.session.completed") {
    const session = event.data.object as Stripe.Checkout.Session;
    if (session.mode === "subscription" && session.subscription) {
      subscriptionId = typeof session.subscription === "string" ? session.subscription : session.subscription.id;
    }
  }
  if (!subscriptionId) return; // not an event this app uses
  // Deliveries for one subscription can run at the same time and write in any order: each
  // writes what Stripe says, then reads again until what it wrote is still Stripe's state, so
  // the last write always shows a state read after every earlier write.
  let written: string | null = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    const sub = await deps.stripe.subscriptions.retrieve(subscriptionId);
    const state = JSON.stringify([sub.status, sub.customer, sub.metadata, sub.items.data.map((i) => [i.price.id, i.current_period_end])]);
    if (state === written) return;
    await applySubscription(deps, sub);
    written = state;
  }
  throw new Error(`The subscription ${subscriptionId} kept changing.`);
}

/** Writes a Stripe subscription's state to its user's row. */
async function applySubscription(deps: BillingDeps, sub: Stripe.Subscription): Promise<void> {
  const customerId = typeof sub.customer === "string" ? sub.customer : sub.customer.id;
  let userId: string | undefined = sub.metadata?.user_id;
  if (!userId) {
    const { data, error } = await deps.admin.from("subscriptions").select("user_id").eq("stripe_customer_id", customerId).maybeSingle();
    if (error) throw new Error(`Finding the customer: ${error.message}`);
    userId = (data as { user_id: string } | null)?.user_id;
  }
  if (!userId) return; // not a customer of this app
  const item = sub.items.data[0];
  const priceId = item?.price.id;
  const { data: plan, error: planError } = await deps.admin.from("plans").select("id").eq("stripe_price_id", priceId).maybeSingle();
  if (planError) throw new Error(`Reading the plan: ${planError.message}`);
  if (!plan) throw new Error(`No plan is sold through the Stripe price ${priceId}.`);
  const row = await subscriptionOf(deps.admin, userId);
  // Another subscription of the user is in force: the end of this one does not end that one.
  if (row?.stripe_subscription_id && row.stripe_subscription_id !== sub.id && IN_FORCE.has(row.status) && !IN_FORCE.has(sub.status)) return;
  const { error } = await deps.admin.from("subscriptions").upsert(
    {
      user_id: userId,
      plan_id: (plan as { id: string }).id,
      status: sub.status,
      stripe_customer_id: customerId,
      stripe_subscription_id: sub.id,
      current_period_end: item?.current_period_end ? new Date(item.current_period_end * 1000).toISOString() : null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "user_id" },
  );
  if (error?.code === FOREIGN_KEY_VIOLATION) return; // the account was deleted
  if (error) throw new Error(`Saving the subscription: ${error.message}`);
}

/** The access token of a request (Authorization: Bearer …). */
function bearer(request: Request): string {
  const header = request.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) throw new BillingError("Sign in to manage your plan.", 401);
  return token;
}

/** Runs a billing request: JSON answers, BillingErrors with their status, others as 500. */
async function respond(deps: BillingDeps | null, run: (deps: BillingDeps) => Promise<unknown>): Promise<Response> {
  if (!deps) return Response.json({ error: "Billing is not set up on this server." }, { status: 503 });
  try {
    return Response.json((await run(deps)) ?? { received: true });
  } catch (error) {
    if (error instanceof BillingError) return Response.json({ error: error.message }, { status: error.status });
    console.error("billing:", error);
    return Response.json({ error: "Billing failed. Try again later." }, { status: 500 });
  }
}

/** Counts a billing request of `user`; throws a 429 BillingError past the limit. */
async function takeRequest(deps: BillingDeps, user: BillingUser): Promise<void> {
  const { data, error } = await deps.admin.rpc("take_billing_request", { p_user: user.id, p_limit: BILLING_REQUESTS, p_window: BILLING_WINDOW });
  if (error) throw new Error(`could not count the billing request: ${error.message}`);
  if (data !== true) throw new BillingError("Too many billing requests. Wait a few minutes and try again.", 429);
}

export function checkoutRoute(request: Request, deps: BillingDeps | null): Promise<Response> {
  return respond(deps, async (d) => {
    const user = await d.verifyUser(bearer(request));
    await takeRequest(d, user);
    const body = (await request.json().catch(() => null)) as { plan?: unknown } | null;
    if (typeof body?.plan !== "string") throw new BillingError("Choose a plan.", 400);
    return { url: await startCheckout(d, user, body.plan, new URL(request.url).origin) };
  });
}

export function portalRoute(request: Request, deps: BillingDeps | null): Promise<Response> {
  return respond(deps, async (d) => {
    const user = await d.verifyUser(bearer(request));
    await takeRequest(d, user);
    return { url: await openPortal(d, user, new URL(request.url).origin) };
  });
}

export function webhookRoute(request: Request, deps: BillingDeps | null): Promise<Response> {
  return respond(deps, async (d) => {
    await handleWebhook(d, await request.text(), request.headers.get("stripe-signature"));
    return { received: true };
  });
}
