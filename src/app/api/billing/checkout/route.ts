import { billingDeps, checkoutRoute } from "@/server/billing";

export function POST(request: Request): Promise<Response> {
  return checkoutRoute(request, billingDeps());
}
