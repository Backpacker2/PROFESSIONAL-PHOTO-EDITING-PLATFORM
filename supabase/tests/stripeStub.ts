import http from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A stand-in for the few Stripe API calls the billing code makes, so the real `stripe` SDK can
 * be tested end to end (its request encoding and response parsing) without network access:
 * customers, Checkout and Billing Portal sessions are created, subscriptions are whatever the
 * test puts in `subscriptions`. Every request is recorded with its form-encoded parameters.
 * Not Stripe: it validates nothing beyond what these tests check (no stripe-mock or test-mode
 * account was reachable here).
 */

export interface StripeRequest {
  method: string;
  path: string;
  params: URLSearchParams;
}

export interface StripeStub {
  port: number;
  requests: StripeRequest[];
  /** Subscriptions by id, as GET /v1/subscriptions/:id returns them. */
  subscriptions: Map<string, Record<string, unknown>>;
  stop(): Promise<void>;
}

export async function startStripeStub(): Promise<StripeStub> {
  const requests: StripeRequest[] = [];
  const subscriptions = new Map<string, Record<string, unknown>>();
  let n = 0;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://stripe.test");
      const params = new URLSearchParams(req.method === "GET" ? url.search : body);
      requests.push({ method: req.method ?? "", path: url.pathname, params });
      const send = (status: number, json: unknown) => {
        res.writeHead(status, { "content-type": "application/json", "request-id": `req_${++n}` });
        res.end(JSON.stringify(json));
      };
      const metadata = (prefix = "metadata") =>
        Object.fromEntries([...params].filter(([k]) => k.startsWith(`${prefix}[`)).map(([k, v]) => [k.slice(prefix.length + 1, -1), v]));
      if (req.method === "POST" && url.pathname === "/v1/customers") {
        return send(200, { id: `cus_${++n}`, object: "customer", email: params.get("email"), metadata: metadata() });
      }
      if (req.method === "POST" && url.pathname === "/v1/checkout/sessions") {
        const id = `cs_${++n}`;
        return send(200, { id, object: "checkout.session", mode: params.get("mode"), url: `https://checkout.stripe.test/${id}` });
      }
      if (req.method === "POST" && url.pathname === "/v1/billing_portal/sessions") {
        const id = `bps_${++n}`;
        return send(200, { id, object: "billing_portal.session", url: `https://billing.stripe.test/${id}` });
      }
      const sub = /^\/v1\/subscriptions\/([^/]+)$/.exec(url.pathname);
      if (req.method === "GET" && sub) {
        const found = subscriptions.get(decodeURIComponent(sub[1]));
        if (found) return send(200, found);
        return send(404, { error: { type: "invalid_request_error", code: "resource_missing", message: `No such subscription: '${sub[1]}'` } });
      }
      send(404, { error: { type: "invalid_request_error", message: `Unrecognized request URL (${req.method}: ${url.pathname})` } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as AddressInfo).port,
    requests,
    subscriptions,
    stop: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

/** A subscription object as Stripe returns it (the fields the billing code reads). */
export function subscription(id: string, fields: { customer: string; status: string; price: string; userId?: string; periodEnd?: number }): Record<string, unknown> {
  return {
    id,
    object: "subscription",
    customer: fields.customer,
    status: fields.status,
    metadata: fields.userId ? { user_id: fields.userId } : {},
    items: {
      object: "list",
      data: [{ id: `si_${id}`, object: "subscription_item", price: { id: fields.price, object: "price" }, current_period_end: fields.periodEnd ?? 1_900_000_000 }],
    },
  };
}
