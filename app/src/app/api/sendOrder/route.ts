import { CREATE_ORDER_MUTATION } from "@/query/order";
import { waitUntil } from "@vercel/functions";
import { NextRequest, NextResponse } from "next/server";

import { accountError, privateJson } from "@/lib/accountApi";
import { sessionDigest } from "@/lib/accountSession";
import { publishAfterOrder } from "@/lib/catalogPublish";
import { submitCheckout } from "@/lib/checkoutV2";
import { deliveryDeps } from "@/lib/orderDelivery";
import { ordersPaused } from "@/lib/ordersPaused";
import { isPrivateOrder, placeOrder } from "@/lib/placeOrder";
import { createRateLimiter } from "@/lib/rateLimit";
import { readLimitedBody } from "@/lib/readLimitedBody";
import { accountEnabled, MIN_MUTATION_MS, strapiGraphql } from "@/lib/strapi";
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
  const privateRequest = request.headers.get("x-customer-action") === "1";
  if (ordersPaused() && !privateRequest)
    return accountError(503, "ORDERS_PAUSED");
  const tooLarge = () => accountError(413, "PAYLOAD_TOO_LARGE");
  const declaredLength = Number(request.headers.get("content-length"));
  if (declaredLength > MAX_BODY_BYTES) return tooLarge();
  const rawBody = await readLimitedBody(request, MAX_BODY_BYTES);
  if (rawBody === null) return tooLarge();

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return privateJson({ error: "INVALID_ORDER", fields: [] }, 400);
  }

  const isPrivate = privateRequest || isPrivateOrder(body);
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
  const common = {
    delivery: deliveryDeps(STRAPI_NOTIFICATION_TIMEOUT_MS, deliveryDeadline),
    rateLimit: () => orderRateLimiter.check(clientIp),
    attemptLimit: () => orderAttemptLimiter.check(clientIp),
    canSweep: () => Date.now() - startedAt < SWEEP_START_LIMIT_MS,
    defer: waitUntil
  };
  if (isPrivate)
    return submitCheckout(request, body, clientIp, {
      ...common,
      graphql: (query, variables) =>
        strapiGraphql(query, variables, STRAPI_CALL_TIMEOUT_MS),
      onOrderAccepted: publishAfterOrder
    });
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
    ...common,
    recoveryOnly:
      request.headers.get("x-order-recovery") === "1" ||
      Boolean(sessionDigest(request) && accountEnabled()),
    onOrderAccepted: (products, orderId) =>
      createAttempted ? publishAfterOrder(products, orderId) : Promise.resolve()
  });
  return NextResponse.json(result, {
    status,
    headers: { ...headers, "Cache-Control": "no-store" }
  });
}
