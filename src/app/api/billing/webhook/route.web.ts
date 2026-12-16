import { billingDeps, webhookRoute } from "@/server/billing";

export function POST(request: Request): Promise<Response> {
  return webhookRoute(request, billingDeps());
}
