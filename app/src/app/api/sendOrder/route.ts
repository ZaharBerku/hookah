import { CREATE_ORDER_MUTATION } from "@/query/order";
import { waitUntil } from "@vercel/functions";
import { NextRequest, NextResponse } from "next/server";

import { publishAfterOrder } from "@/lib/catalogPublish";
import { deliveryDeps } from "@/lib/orderDelivery";
import { ordersPaused } from "@/lib/ordersPaused";
import { placeOrder } from "@/lib/placeOrder";
import { createRateLimiter } from "@/lib/rateLimit";
import { readLimitedBody } from "@/lib/readLimitedBody";
import { MIN_MUTATION_MS, strapiGraphql } from "@/lib/strapi";
import { getClientIp } from "@/utils/helpers/getClientIp";

export const maxDuration = 20;

const MAX_BODY_BYTES = 20_000;
const STRAPI_BUDGET_MS = 5500;
const STRAPI_CALL_TIMEOUT_MS = 3000;
const STRAPI_RECOVERY_TIMEOUT_MS = 1500;
const STRAPI_NOTIFICATION_TIMEOUT_MS = 2000;
const SWEEP_START_LIMIT_MS = 6000;
// Leaves a second of maxDuration for the answer.
const DELIVERY_BUDGET_MS = 19_000;
const orderRateLimiter = createRateLimiter({
  limit: 5,
  windowMs: 10 * 60 * 1000
});
const orderAttemptLimiter = createRateLimiter({
  limit: 30,
  windowMs: 10 * 60 * 1000
});

export async function POST(request: NextRequest) {
  const startedAt = Date.now();
  if (ordersPaused()) {
    return NextResponse.json({ error: "ORDERS_PAUSED" }, { status: 503 });
  }
  const tooLarge = () =>
    NextResponse.json({ error: "PAYLOAD_TOO_LARGE" }, { status: 413 });
  const declaredLength = Number(request.headers.get("content-length"));
  if (declaredLength > MAX_BODY_BYTES) return tooLarge();
  const rawBody = await readLimitedBody(request, MAX_BODY_BYTES);
  if (rawBody === null) return tooLarge();

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return NextResponse.json(
      { error: "INVALID_ORDER", fields: [] },
      { status: 400 }
    );
  }

  const deliveryDeadline = startedAt + DELIVERY_BUDGET_MS;
  const strapiDeadline = Math.min(
    Date.now() + STRAPI_BUDGET_MS,
    deliveryDeadline
  );
  const lookupRetryDeadline = strapiDeadline - MIN_MUTATION_MS;
  let retried = false;
  // A replay of an order accepted by an earlier request moved no stock, so it refreshes nothing.
  let createAttempted = false;
  const clientIp = await getClientIp();
  const {
    status,
    body: result,
    headers
  } = await placeOrder(body, {
    graphql: (query, variables, options) => {
      if (options?.recovery) {
        return strapiGraphql(
          query,
          variables,
          STRAPI_RECOVERY_TIMEOUT_MS,
          strapiDeadline
        );
      }
      const isCreate = query === CREATE_ORDER_MUTATION;
      if (isCreate) createAttempted = true;
      // Once a retry has spent time, a later lookup must end early enough for the create too.
      const callDeadline =
        retried && !isCreate ? lookupRetryDeadline : strapiDeadline;
      return strapiGraphql(
        query,
        variables,
        Math.min(
          STRAPI_CALL_TIMEOUT_MS,
          Math.max(callDeadline - Date.now(), 1)
        ),
        isCreate ? strapiDeadline : lookupRetryDeadline,
        () => {
          retried = true;
        }
      );
    },
    delivery: deliveryDeps(STRAPI_NOTIFICATION_TIMEOUT_MS, deliveryDeadline),
    rateLimit: () => orderRateLimiter.check(clientIp),
    attemptLimit: () => orderAttemptLimiter.check(clientIp),
    canSweep: () => Date.now() - startedAt < SWEEP_START_LIMIT_MS,
    defer: waitUntil,
    onOrderAccepted: (products, orderId) => {
      if (createAttempted) publishAfterOrder(products, orderId);
    }
  });
  return NextResponse.json(result, {
    status,
    headers: { ...headers, "Cache-Control": "no-store" }
  });
}
