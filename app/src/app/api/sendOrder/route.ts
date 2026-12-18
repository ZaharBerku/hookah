import { CREATE_ORDER_MUTATION } from "@/query/order";
import { waitUntil } from "@vercel/functions";
import { NextRequest, NextResponse } from "next/server";

import { publishAfterOrder } from "@/lib/catalogPublish";
import { ordersPaused } from "@/lib/ordersPaused";
import { placeOrder } from "@/lib/placeOrder";
import { createRateLimiter } from "@/lib/rateLimit";
import {
  claimOrderNotification,
  markOrderNotified,
  strapiGraphql
} from "@/lib/strapi";
import { sendTelegramMessages } from "@/lib/telegram";
import { getClientIp } from "@/utils/helpers/getClientIp";

export const maxDuration = 20;

const MAX_BODY_BYTES = 20_000;
const STRAPI_BUDGET_MS = 5500;
const STRAPI_CALL_TIMEOUT_MS = 3000;
const STRAPI_RECOVERY_TIMEOUT_MS = 1500;
const STRAPI_NOTIFICATION_TIMEOUT_MS = 2000;
const SWEEP_START_LIMIT_MS = 6000;
const orderRateLimiter = createRateLimiter({
  limit: 5,
  windowMs: 10 * 60 * 1000
});
const orderAttemptLimiter = createRateLimiter({
  limit: 30,
  windowMs: 10 * 60 * 1000
});

const readLimitedBody = async (request: NextRequest, maxBytes: number) => {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
};

export async function POST(request: NextRequest) {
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

  const startedAt = Date.now();
  const strapiDeadline = startedAt + STRAPI_BUDGET_MS;
  // A replay of an order accepted by an earlier request moved no stock, so it refreshes nothing.
  let createAttempted = false;
  const clientIp = await getClientIp();
  const {
    status,
    body: result,
    headers
  } = await placeOrder(body, {
    graphql: (query, variables, options) => {
      if (query === CREATE_ORDER_MUTATION) createAttempted = true;
      return strapiGraphql(
        query,
        variables,
        options?.recovery
          ? STRAPI_RECOVERY_TIMEOUT_MS
          : Math.min(
              STRAPI_CALL_TIMEOUT_MS,
              Math.max(strapiDeadline - Date.now(), 1)
            )
      );
    },
    notify: sendTelegramMessages,
    claimNotification: (orderId) =>
      claimOrderNotification(orderId, STRAPI_NOTIFICATION_TIMEOUT_MS),
    markNotified: (orderId, posts) =>
      markOrderNotified(orderId, posts, STRAPI_NOTIFICATION_TIMEOUT_MS),
    rateLimit: () => orderRateLimiter.check(clientIp),
    attemptLimit: () => orderAttemptLimiter.check(clientIp),
    canSweep: () => Date.now() - startedAt < SWEEP_START_LIMIT_MS,
    defer: waitUntil,
    onOrderAccepted: (products, orderId) => {
      if (createAttempted) publishAfterOrder(products, orderId);
    }
  });
  return NextResponse.json(result, { status, headers });
}
