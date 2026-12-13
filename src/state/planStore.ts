"use client";

import { create } from "zustand";
import { cloudClient } from "@/modules/sync/cloud";

/**
 * The signed-in account's plan, the plans on sale and the way to buy or manage one: the server's
 * billing routes (src/app/api/billing) open Stripe Checkout or the Billing Portal, and Stripe's
 * webhook changes the subscription, so the plan shown here follows once Stripe has confirmed.
 */

export interface PlanInfo {
  id: string;
  name: string;
  sort_order: number;
  max_photos: number | null;
  storage_bytes: number | null;
  cloud_ai: boolean;
  /** Set when the plan is sold (through this Stripe price). */
  stripe_price_id: string | null;
}

export interface SubscriptionInfo {
  plan_id: string;
  status: string;
  current_period_end: string | null;
  stripe_subscription_id: string | null;
}

interface PlanState {
  plans: PlanInfo[];
  /** The plan in force (public.my_plan). */
  current: PlanInfo | null;
  subscription: SubscriptionInfo | null;
  /** Waiting for the plans, or for a Stripe page to open. */
  busy: boolean;
  /** Reading the plan failed. */
  loadError: string | null;
  /** Opening a Stripe page failed (kept when the plan is read again). */
  error: string | null;
  /** Shown after returning from Stripe Checkout (the cloud dialog opens with it). */
  notice: string | null;
  load(): Promise<void>;
  upgrade(planId: string): Promise<void>;
  manage(): Promise<void>;
  /** Reads (once) whether the page was opened by Stripe Checkout returning, and says how it went. */
  takeReturn(): void;
  clear(): void;
}

/** Subscription states in which the plan is in force (as in public.plan_of). */
export const IN_FORCE = new Set(["active", "trialing"]);
/** Subscription states that are over for good; any other can still charge (see server/billing.ts). */
export const ENDED = new Set(["canceled", "incomplete_expired"]);

let returned = false;

/** POSTs to a billing route with the user's access token; returns the Stripe page's address. */
async function billing(path: string, body?: unknown): Promise<string> {
  const client = cloudClient();
  const token = client ? (await client.auth.getSession()).data.session?.access_token : undefined;
  if (!token) throw new Error("Sign in to manage your plan.");
  const response = await fetch(path, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const answer = (await response.json().catch(() => ({}))) as { url?: string; error?: string };
  if (!response.ok || !answer.url) throw new Error(answer.error ?? `Billing failed (${response.status}).`);
  return answer.url;
}

export const usePlan = create<PlanState>((set, get) => ({
  plans: [],
  current: null,
  subscription: null,
  busy: false,
  loadError: null,
  error: null,
  notice: null,

  async load() {
    const client = cloudClient();
    if (!client) return;
    const [plans, current, subscription] = await Promise.all([
      client.from("plans").select("id, name, sort_order, max_photos, storage_bytes, cloud_ai, stripe_price_id").order("sort_order"),
      client.rpc("my_plan"),
      client.from("subscriptions").select("plan_id, status, current_period_end, stripe_subscription_id").maybeSingle(),
    ]);
    const error = plans.error ?? current.error ?? subscription.error;
    if (error) {
      set({ loadError: `Reading your plan: ${error.message}` });
      return;
    }
    set({ loadError: null, plans: plans.data as PlanInfo[], current: current.data as PlanInfo, subscription: subscription.data as SubscriptionInfo | null });
  },

  async upgrade(planId) {
    if (get().busy) return;
    set({ busy: true, error: null });
    try {
      window.location.assign(await billing("/api/billing/checkout", { plan: planId }));
    } catch (error) {
      set({ error: (error as Error).message, busy: false });
    }
  },

  async manage() {
    if (get().busy) return;
    set({ busy: true, error: null });
    try {
      window.location.assign(await billing("/api/billing/portal"));
    } catch (error) {
      set({ error: (error as Error).message, busy: false });
    }
  },

  takeReturn() {
    if (returned || typeof window === "undefined") return;
    returned = true;
    const url = new URL(window.location.href);
    const result = url.searchParams.get("billing");
    if (result !== "success" && result !== "cancelled") return;
    url.searchParams.delete("billing");
    window.history.replaceState(window.history.state, "", url);
    set({
      notice:
        result === "success"
          ? "Thank you! Your plan changes as soon as Stripe confirms the payment (usually within a minute)."
          : "Checkout was cancelled; your plan has not changed.",
    });
  },

  clear() {
    set({ plans: [], current: null, subscription: null, loadError: null, error: null, busy: false });
  },
}));
