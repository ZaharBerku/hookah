import type { NextRequest } from "next/server";
import { z } from "zod";

import { accountError, privateJson, validAccountWrite } from "@/lib/accountApi";
import { createOrderNotifier } from "@/lib/orderNotifier";
import {
  orderAmount,
  orderCustomer,
  orderError,
  protectedCheckout
} from "@/lib/orderPortal";
import { orderSession } from "@/lib/orderSession";
import { ordersPaused } from "@/lib/ordersPaused";
import { acceptedProducts, type OrderDeps } from "@/lib/placeOrder";
import { orderPortalEnabled, strapiOrderPortal } from "@/lib/strapi";

const requestSchema = protectedCheckout(true);
const accepted = z.object({
  ok: z.literal(true),
  noCall: z.literal(true).optional(),
  receipt: z.object({
    transaction_id: z.string().regex(/^[1-9]\d*$/),
    currency: z.literal("UAH"),
    value: orderAmount.nullable(),
    purchaseId: z
      .string()
      .regex(/^[A-Za-z0-9_-]{43}$/)
      .optional(),
    contentRevision: z.number().int().positive().optional(),
    goodsKop: z.number().int().nonnegative().optional(),
    packingKop: z.number().int().nonnegative().nullish(),
    packingState: z
      .enum(["none", "fixed", "final", "estimated", "unknown"])
      .optional(),
    totalKop: z.number().int().nonnegative().nullish(),
    packing: orderAmount.optional(),
    items: z
      .array(
        z.object({
          item_id: z.string(),
          item_name: z.string(),
          item_category: z.string().optional(),
          quantity: z.number().int().positive(),
          price: z.number().nonnegative()
        })
      )
      .min(1)
  }),
  status: z.string(),
  ref: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  revision: z.number().int().positive(),
  replayed: z.boolean()
});

export async function submitCheckout(
  request: NextRequest,
  input: unknown,
  ip: string,
  deps: OrderDeps
) {
  if (!validAccountWrite(request) || request.nextUrl.search)
    return accountError(403, "FORBIDDEN");
  const checkout = requestSchema.safeParse(input);
  if (!checkout.success) return accountError(400, "INVALID_ORDER");
  const guest = orderSession(request);
  if (!guest) return accountError(403, "COOKIES_REQUIRED");
  const attempt = deps.attemptLimit?.();
  if (attempt && !attempt.allowed)
    return orderError(
      429,
      { error: "RATE_LIMITED" },
      attempt.retryAfterSeconds
    );
  const slot = deps.rateLimit?.();
  try {
    const { replayOnly, ...data } = checkout.data;
    const result = await strapiOrderPortal("submit", {
      ip,
      checkout: data,
      replayOnly,
      sessionDigest: guest.sessionDigest,
      ...orderCustomer(request),
      paused: ordersPaused() || !orderPortalEnabled(),
      rateLimited: slot?.allowed === false
    });
    const body = await result.json();
    if (!result.ok) {
      if (
        result.status < 500 ||
        ["ORDERS_PAUSED", "STOCK_BUSY", "PORTAL_UNAVAILABLE"].includes(
          body?.error
        )
      )
        slot?.release();
      return orderError(result.status, body, slot?.retryAfterSeconds);
    }
    const saved = accepted.parse(body);
    const id = saved.receipt.transaction_id;
    if (saved.replayed) slot?.release();
    else {
      // The notification is read after commit and can already reflect an edit.
      const current = acceptedProducts(body.notification?.order);
      const products = new Map(current.map((item) => [item.compositeId, item]));
      for (const { item_id: compositeId } of saved.receipt.items) {
        if (compositeId && !products.has(compositeId)) {
          products.set(compositeId, { compositeId });
        }
      }
      try {
        deps.onOrderAccepted?.(Array.from(products.values()), id);
      } catch {
        console.error("Order publication could not be scheduled");
      }
    }
    if (body.notification) {
      try {
        const notifier = createOrderNotifier(deps);
        await notifier.notifyOrder(body.notification, id);
        if (
          !saved.replayed &&
          notifier.state.delivered &&
          !notifier.state.markFailed &&
          deps.canSweep?.()
        ) {
          const sweep = notifier
            .sweep(2, 10)
            .catch(() => console.error("Order notification sweep failed"));
          if (deps.defer) deps.defer(sweep);
          else await sweep;
        }
      } catch {
        console.error("Order notification failed");
      }
    }
    return privateJson(saved);
  } catch {
    return accountError(503, "UPSTREAM_ERROR");
  }
}
