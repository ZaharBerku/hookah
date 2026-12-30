import { ipAddress } from "@vercel/functions";
import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import {
  accountError,
  privateJson,
  readAccountInput,
  validAccountWrite
} from "@/lib/accountApi";
import { sessionDigest } from "@/lib/accountSession";
import {
  customerQuote,
  pricingConsent,
  validConsent
} from "@/lib/customerQuote";
import { clearOrderSession, orderSession } from "@/lib/orderSession";
import {
  orderDetail,
  orderList,
  orderQuery,
  reference as secret
} from "@/lib/orderView";
import { ordersPaused } from "@/lib/ordersPaused";
import { promoQuoteId, promoRequest } from "@/lib/promoQuote";
import {
  accountConfigured,
  orderPortalEnabled,
  strapiOrderPortal
} from "@/lib/strapi";

export const attemptKey = z.string().regex(/^v2\.[A-Za-z0-9_-]{43}$/);
export const orderAmount = z
  .number()
  .nonnegative()
  .refine((amount) => {
    const kop = Math.round(amount * 100);
    return Number.isSafeInteger(kop) && kop / 100 === amount;
  });
export const receiptItems = z
  .array(
    z.object({
      item_id: z.string(),
      item_name: z.string(),
      item_category: z.string().optional(),
      quantity: z.number().int().positive(),
      price: z.number().nonnegative()
    })
  )
  .min(1);
const common = z
  .object({
    version: z.literal(2),
    name: z.string().optional(),
    lastName: z.string().optional(),
    city: z.string().optional(),
    phone: z.string().optional(),
    locale: z.string().optional(),
    deliveryType: z.string().optional(),
    warehouses: z.string().nullish(),
    street: z.string().nullish(),
    house: z.string().nullish(),
    apartment: z.string().nullish(),
    items: promoRequest.shape.items.optional(),
    promocode: z.string().nullish(),
    contactMode: z.literal("call"),
    otherRecipient: z.null().optional(),
    telegramIntent: z.null().optional(),
    paymentMethod: z.null().optional(),
    terms: z.null().optional(),
    comment: z.null().optional()
  })
  .strict();

export const protectedCheckout = (submit: boolean) => {
  const base = common.extend({
    idempotencyKey: submit ? attemptKey : z.undefined(),
    replayOnly: submit ? z.boolean().optional() : z.undefined()
  });
  return z.union([
    base.extend({
      expectedTotal: orderAmount,
      promoQuoteId: promoQuoteId.optional()
    }),
    base
      .extend({
        ...pricingConsent.shape,
        contactMode: z.enum(["call", "noCall"]),
        paymentMethod: z.enum(["cod", "transfer"]).nullish()
      })
      .refine(validConsent)
      .refine(
        (data) =>
          ["estimated", "unknown"].includes(data.packingState) ||
          (data.contactMode === "call" && data.paymentMethod == null)
      )
  ]);
};

const inputSchemas = {
  session: z.union([
    z.object({}).strict(),
    z
      .object({
        checkout: protectedCheckout(false),
        sessionVersion: z.string().min(1).max(100).optional(),
        asGuest: z.boolean().optional()
      })
      .strict()
  ]),
  query: orderQuery,
  restore: z.object({ code: secret }).strict(),
  action: z
    .object({
      command: z.union([
        z
          .object({
            kind: z.literal("claimPurchase"),
            ref: secret,
            purchaseId: secret,
            actionId: z.string().regex(/^[A-Za-z0-9_-]{8,100}$/),
            sessionVersion: z.string().min(1).max(100).optional()
          })
          .strict(),
        z
          .object({
            kind: z.literal("paymentDetails"),
            ref: secret,
            expectedRevision: z.number().int().positive(),
            sessionVersion: z.string().min(1).max(100),
            intent: z.enum(["copy", "view"])
          })
          .strict(),
        z
          .object({
            kind: z.literal("decideProposal"),
            ref: secret,
            expectedRevision: z.number().int().positive(),
            sessionVersion: z.string().min(1).max(100),
            proposalId: secret,
            decision: z.enum([
              "accept",
              "decline",
              "ordinary",
              "change",
              "cancel"
            ])
          })
          .strict(),
        z
          .object({ kind: z.literal("issueTransferCode"), ref: secret })
          .strict(),
        z
          .object({
            kind: z.literal("cancelTransfer"),
            ref: secret,
            actionId: z.string().regex(/^[A-Za-z0-9_-]{8,100}$/),
            expectedRevision: z.number().int().positive(),
            payload: z.object({}).strict()
          })
          .strict()
      ])
    })
    .strict()
};
const expiresAt = z.number().int().positive();
const view = z.object({
  ref: secret,
  status: z.string().nullable(),
  revision: z.number().int().positive(),
  contentRevision: z.number().int().positive(),
  allowedActions: z.array(z.enum(["issueTransferCode", "cancelTransfer"]))
});
const paymentDetails = z.object({
  details: z.string().trim().min(1),
  amountKop: z.number().int().positive().safe(),
  revision: z.number().int().positive()
});
const outputs = {
  session: z.object({ expiresAt, idempotencyKey: attemptKey.optional() }),
  query: view.or(
    view.extend({
      revision: z.null(),
      contentRevision: z.null(),
      allowedActions: z.tuple([])
    })
  ),
  restore: z.object({ ref: secret, expiresAt }),
  action: z.union([
    z.object({
      code: secret,
      expiresAt,
      transferVersion: z.string().uuid().optional()
    }),
    z.object({ purchase: z.literal(false) }),
    z.object({
      purchase: z.literal(true),
      receipt: z
        .object({
          transaction_id: secret,
          currency: z.literal("UAH"),
          value: orderAmount,
          items: receiptItems
        })
        .optional()
    }),
    z.object({ outcome: z.object({ accepted: z.boolean() }), view })
  ])
};
const errorSchema = z.object({
  error: z.enum([
    "INVALID_ORDER",
    "INVALID_QUERY",
    "ORDER_ACCESS",
    "SESSION_CHANGED",
    "ATTEMPT_CHANGED",
    "ATTEMPT_UNUSED",
    "INVALID_ACTION",
    "STALE_ORDER",
    "ACTION_CONFLICT",
    "ORDER_LIMIT",
    "ORDERS_PAUSED",
    "STOCK_BUSY",
    "RATE_LIMITED",
    "OUT_OF_STOCK",
    "PROMOCODE_INVALID",
    "PROMOCODE_CHANGED",
    "TOTAL_CHANGED",
    "PORTAL_UNAVAILABLE",
    "UPSTREAM_ERROR"
  ]),
  fields: z.array(z.string()).optional(),
  expectedTotal: orderAmount.optional(),
  quote: customerQuote.optional(),
  retryAfterSeconds: z.number().int().positive().optional(),
  items: z
    .array(
      z.object({
        compositeId: z.string(),
        name: z.string().nullable().optional(),
        available: z.number(),
        missing: z.boolean().optional()
      })
    )
    .optional()
});

export function orderError(status: number, data: unknown, retry?: number) {
  const parsed = errorSchema.safeParse(data);
  if (!parsed.success && (status === 401 || status === 403))
    return accountError(status, "ORDER_ACCESS");
  if (!parsed.success) return accountError(503, "PORTAL_UNAVAILABLE");
  const response = privateJson(parsed.data, status);
  const seconds = parsed.data.retryAfterSeconds ?? retry;
  if (status === 429 && seconds)
    response.headers.set("Retry-After", String(seconds));
  return response;
}

export function orderReadError(status: number, data: unknown) {
  if ([401, 403, 404].includes(status))
    return accountError(status, "ORDER_ACCESS");
  if (status === 429) {
    const parsed = errorSchema.safeParse(data);
    return orderError(status, {
      error: "RATE_LIMITED",
      retryAfterSeconds: parsed.success
        ? parsed.data.retryAfterSeconds
        : undefined
    });
  }
  return orderError(status, data);
}

export function orderCustomer(request: NextRequest) {
  const digest = sessionDigest(request);
  if (digest && !accountConfigured()) return { accountCookiePresent: true };
  return { customerSessionDigest: digest };
}

export async function revokeOrderSession(request: NextRequest) {
  const guest = orderSession(request);
  if (!guest) return;
  const result = await strapiOrderPortal("session", {
    ip: ipAddress(request) ?? "127.0.0.1",
    sessionDigest: guest.sessionDigest,
    logout: true
  });
  if (!result.ok || (await result.json())?.signedOut !== true)
    throw new Error("Logout failed");
}

export const orderOperation =
  (operation: keyof typeof inputSchemas) => async (request: NextRequest) => {
    if (!validAccountWrite(request)) return accountError(403, "FORBIDDEN");
    const raw = await readAccountInput(
      request,
      operation === "session" ? 20_000 : 2048
    ).catch(() => accountError(400, "INVALID_INPUT"));
    if (raw instanceof NextResponse) return raw;
    const parsed = inputSchemas[operation].safeParse(raw);
    if (!parsed.success) return accountError(400, "INVALID_INPUT");
    if (operation === "query" && raw.kind && !orderPortalEnabled())
      return accountError(404);
    const establishing = operation === "session";
    if (establishing && raw.checkout) {
      if (!orderPortalEnabled()) return accountError(503, "PORTAL_UNAVAILABLE");
      if (ordersPaused()) return accountError(503, "ORDERS_PAUSED");
    }
    const guest = orderSession(request, establishing);
    const customer = orderCustomer(request);
    const customerAction =
      operation === "action" &&
      ["decideProposal", "claimPurchase", "paymentDetails"].includes(
        (raw.command as { kind: string }).kind
      );
    if (customerAction && !orderPortalEnabled()) return accountError(404);
    if (
      !guest &&
      !(
        (operation === "query" || customerAction) &&
        customer.customerSessionDigest
      )
    ) {
      if (
        operation === "query" &&
        raw.kind === "list" &&
        !raw.sessionVersion &&
        !raw.cursor
      )
        return privateJson({
          items: [],
          nextCursor: null,
          activeCount: 0,
          sessionVersion: null
        });
      return accountError(403, "COOKIES_REQUIRED");
    }
    try {
      const result = await strapiOrderPortal(operation, {
        ...parsed.data,
        ip: ipAddress(request) ?? "127.0.0.1",
        sessionDigest: guest?.sessionDigest,
        ...customer,
        ...(establishing && { create: guest?.create })
      });
      const body = await result.json().catch(() => null);
      if (!result.ok) {
        if (operation === "query") return orderReadError(result.status, body);
        const failure = orderError(result.status, body);
        if (establishing && body?.error === "ORDER_ACCESS" && !guest?.create)
          clearOrderSession(failure);
        return failure;
      }
      const schema =
        operation === "query" && raw.kind
          ? raw.kind === "detail"
            ? orderDetail
            : orderList
          : operation === "action" &&
              (raw.command as { kind: string }).kind === "paymentDetails"
            ? paymentDetails
            : outputs[operation];
      const response = privateJson(schema.parse(body));
      if (establishing) guest?.commit(response);
      return response;
    } catch {
      return accountError(503, "PORTAL_UNAVAILABLE");
    }
  };
