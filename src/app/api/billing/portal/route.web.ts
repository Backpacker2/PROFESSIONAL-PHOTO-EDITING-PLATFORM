import { billingDeps, portalRoute } from "@/server/billing";

export function POST(request: Request): Promise<Response> {
  return portalRoute(request, billingDeps());
}
