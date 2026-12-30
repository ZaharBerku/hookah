import { z } from "zod";

import { proposal } from "@/lib/customerQuote";

export const reference = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const count = z.number().int().nonnegative();
const positive = z.number().int().positive();
const instant = z.string().datetime().nullable();
const sessionVersion = z.string().min(1).max(100);
const filter = z.enum(["all", "active", "done", "cancelled"]);
const limit = positive.max(50).optional();
export const orderQuery = z.union([
  z.object({ ref: reference }).strict(),
  z
    .object({
      kind: z.literal("detail"),
      ref: reference,
      sessionVersion: sessionVersion.optional()
    })
    .strict(),
  z
    .object({
      kind: z.literal("list"),
      filter: filter.optional(),
      cursor: reference.nullish(),
      limit,
      sessionVersion: sessionVersion.optional()
    })
    .strict(),
  z.object({ kind: z.literal("overview"), limit, sessionVersion }).strict()
]);
const line = z.object({
  name: z.string().nullable(),
  quantity: positive.nullable(),
  price: z.number().nonnegative().nullable(),
  discount: z.number().min(0).max(100).nullable(),
  unitKop: count.nullable(),
  lineKop: count.nullable()
});
const exception = z.enum([
  "pending",
  "missing",
  "refused",
  "return",
  "redirected",
  "deleted"
]);
const access = z.object({
  ref: reference,
  status: z.string().nullable(),
  revision: positive.nullable(),
  contentRevision: positive.nullable(),
  allowedActions: z.array(z.enum(["issueTransferCode", "cancelTransfer"]))
});
const summary = access.extend({
  number: positive,
  createdAt: instant,
  updatedAt: instant,
  active: z.boolean(),
  collecting: z.boolean(),
  statusCode: z.enum([
    "processing",
    "confirmed",
    "shipped",
    "done",
    "cancelled",
    "unknown"
  ]),
  guest: z.boolean(),
  archived: z.boolean(),
  paymentMethod: z.enum(["cod", "transfer"]).nullable(),
  items: z.array(line),
  trackingCheckedAt: instant.optional(),
  progress: z
    .object({
      total: positive,
      delivered: count.nullable(),
      problem: exception.nullable()
    })
    .nullable(),
  money: z.object({
    goodsKop: count.nullable(),
    savingsKop: count.nullable(),
    packingKop: count.nullable(),
    totalKop: count.nullable(),
    packingPending: z.boolean().optional(),
    packingState: z
      .enum(["none", "fixed", "final", "estimated", "unknown"])
      .optional(),
    paidKop: count.nullish(),
    refundedKop: count.nullish(),
    refundedGoodsKop: count.nullish(),
    refundedPackingKop: count.nullish(),
    netReceivedKop: count.nullish(),
    balanceKop: z.number().int().nullish(),
    dueKop: count.nullish(),
    collectibleKop: count.nullish(),
    awaitingPaymentVerification: z.boolean().optional(),
    refundDueKop: count.nullish(),
    paid: z.boolean().nullable(),
    refund: z.enum(["partial", "full"]).nullable(),
    refundKop: count.nullable()
  })
});
export const orderList = z.object({
  items: z.array(summary.extend({ itemCount: count })),
  nextCursor: reference.nullable(),
  activeCount: count,
  sessionVersion: sessionVersion.nullable()
});
export const orderDetail = summary.extend({
  transferActive: z.literal(true).optional(),
  transferVersion: z.string().uuid().optional(),
  settledPurchase: z
    .object({ purchaseId: reference, sessionVersion, claimed: z.boolean() })
    .optional(),
  proposal: proposal.optional(),
  transfer: z
    .object({ sessionVersion, amountKop: positive, reminder: z.boolean() })
    .optional(),
  packing: z
    .object({
      checked: z.boolean(),
      pending: z.boolean(),
      followUp: z.object({ proposalId: reference, sessionVersion }).optional(),
      previousTotalKop: count.nullable(),
      decision: z
        .enum(["accept", "decline", "ordinary", "change", "cancel"])
        .nullable()
    })
    .optional(),
  originalItems: z.array(line),
  trackingCheckedAt: instant,
  trackingVersion: count,
  parcels: z.array(
    z.object({
      slot: positive,
      stage: z.union([exception, z.enum(["created", "accepted", "delivered"])]),
      checkedAt: instant,
      ttn: z
        .string()
        .regex(/^[1-9]\d{13}$/)
        .optional()
    })
  ),
  timeline: z.array(
    z.object({
      eventId: z.string(),
      at: z.string().datetime(),
      status: z.string().optional(),
      statusCode: summary.shape.statusCode.optional(),
      kind: z.enum([
        "created",
        "status",
        "items",
        "payment",
        "collecting",
        "added",
        "restored",
        "removed"
      ]),
      source: z
        .enum(["admin", "carrier", "command", "checkout", "guest", "system"])
        .nullable(),
      name: z.string().nullable().optional(),
      quantity: count.optional()
    })
  ),
  deliveryType: z.enum(["warehouse", "courier"]).nullable(),
  canCopyDelivery: z.boolean(),
  cancelReason: z.enum(["client_refused", "supplier_out"]).nullable()
});

export type OrderFilter = z.infer<typeof filter>;
export type OrderList = z.infer<typeof orderList>;
export type OrderView = z.infer<typeof orderDetail>;
export type OrderSummary = z.infer<typeof summary>;
