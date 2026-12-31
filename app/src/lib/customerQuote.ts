import { z } from "zod";

import { promoRequest } from "@/lib/promoQuote";

const choice = z.enum(["personal", "ordinary", "code"]);
const kop = z.number().int().nonnegative().safe();
const id = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const packing = z.enum(["none", "fixed", "estimated", "unknown"]);
export const quoteInput = z
  .object({
    sessionVersion: z.string().min(1).max(100),
    lines: promoRequest.shape.items,
    promocode: promoRequest.shape.name.nullable(),
    delivery: z
      .object({ deliveryType: z.enum(["warehouse", "courier"]) })
      .strict()
      .nullable(),
    choice: choice.optional()
  })
  .strict();

export const pricingConsent = z.object({
  pricingVersion: z.literal(1),
  quoteId: id,
  expectedGoodsKop: kop,
  expectedTotalKop: kop.nullable(),
  packingState: packing
});

export const validConsent = (value: PricingConsent) => {
  const { packingState, expectedGoodsKop, expectedTotalKop } = value;
  return packingState === "unknown"
    ? expectedTotalKop === null
    : expectedTotalKop !== null &&
        (packingState === "none"
          ? expectedTotalKop === expectedGoodsKop
          : expectedTotalKop >= expectedGoodsKop);
};

const line = z.object({
  lineId: z.number().int().positive(),
  compositeId: z.string().min(1),
  quantity: z.number().int().positive(),
  unitKop: kop,
  lineKop: kop,
  benefitLabel: z.enum([
    "base",
    "product",
    "promo",
    "code",
    "personal",
    "at_cost"
  ]),
  notice: z.enum(["ordinary", "adjusted"]).nullable()
});
const totals = z.object({
  choice,
  goodsKop: kop,
  savingsKop: kop,
  personalSavingsKop: kop,
  packingKop: kop.nullable(),
  totalKop: kop.nullable(),
  packingState: packing
});
const option = totals.extend({
  canSubmit: z.boolean(),
  excludesCostCode: z.boolean().optional(),
  lines: z.array(line).min(1)
});

function consistent(
  value: Omit<z.infer<typeof totals>, "packingState"> & {
    packingState: z.infer<typeof packing> | "final";
    lines: z.infer<typeof line>[];
  }
) {
  const { lines, goodsKop, packingState, packingKop, totalKop } = value;
  return (
    new Set(lines.map((item) => item.lineId)).size === lines.length &&
    lines.reduce((sum, item) => sum + item.lineKop, 0) === goodsKop &&
    (packingState === "unknown"
      ? packingKop === null && totalKop === null
      : packingKop !== null &&
        (packingState !== "none" || packingKop === 0) &&
        totalKop === goodsKop + packingKop)
  );
}

const positive = z.number().int().positive();
const charge = z.object({
  carrierPaid: z.boolean(),
  packingKop: kop,
  allocations: z
    .array(z.object({ lineId: positive, quantity: positive }))
    .min(1)
});
const ordinary = totals
  .extend({
    choice: z.literal("ordinary"),
    lines: z.array(line).min(1),
    packingState: z.literal("none"),
    packingKop: z.literal(0),
    totalKop: kop
  })
  .refine(consistent);

export const proposal = totals
  .extend({
    sessionVersion: z.string().min(1).max(100).optional(),
    proposalId: id,
    revision: z.number().int().positive(),
    kind: z.literal("packing").optional(),
    previousTotalKop: kop.nullable(),
    previousPackingKop: kop.nullable().optional(),
    packingState: z.enum(["none", "fixed", "estimated", "unknown", "final"]),
    parcels: z.array(charge).min(1).optional(),
    ordinary: ordinary.optional(),
    pricingVersion: z.literal(1),
    minimumLost: z.boolean(),
    unavailable: z.boolean(),
    lines: z.array(line.extend({ name: z.string() }))
  })
  .refine(consistent)
  .refine((value) => {
    if (!value.kind) return !value.ordinary && !value.parcels;
    if (
      value.packingState !== "final" ||
      !value.parcels ||
      value.totalKop === null
    )
      return false;
    const remaining = new Map(
      value.lines.map((item) => [item.lineId, item.quantity])
    );
    let sum = 0;
    for (const parcel of value.parcels) {
      const ids = new Set<number>();
      for (const { lineId, quantity } of parcel.allocations) {
        if (ids.has(lineId) || (remaining.get(lineId) ?? 0) < quantity)
          return false;
        ids.add(lineId);
        remaining.set(lineId, remaining.get(lineId)! - quantity);
      }
      if (
        parcel.packingKop &&
        (parcel.carrierPaid ||
          !value.lines.some(
            (item) => ids.has(item.lineId) && item.benefitLabel === "at_cost"
          ))
      )
        return false;
      sum += parcel.packingKop;
    }
    const other = value.ordinary;
    return (
      ![...remaining.values()].some(Boolean) &&
      sum === value.packingKop &&
      (!other ||
        (other.totalKop < value.totalKop &&
          other.lines.length === value.lines.length &&
          other.lines.every(
            (item, i) =>
              item.compositeId === value.lines[i].compositeId &&
              item.quantity === value.lines[i].quantity
          )))
    );
  });

export const customerQuote = option
  .extend({
    quoteId: id,
    termsVersion: z.string().regex(/^[a-f0-9]{64}$/),
    pricingVersion: z.literal(1),
    issuedAt: z.number().int().positive(),
    expiresAt: z.number().int().positive(),
    regularKop: kop.nullable(),
    alternatives: z.array(option).max(2)
  })
  .refine((quote) => {
    const options = [quote, ...quote.alternatives];
    return (
      quote.expiresAt > quote.issuedAt &&
      quote.expiresAt - quote.issuedAt <= 600_000 &&
      new Set(options.map((item) => item.choice)).size === options.length &&
      options.every(consistent)
    );
  });

export function matchesCart(quote: CustomerQuote, lines: QuoteInput["lines"]) {
  const quantities = new Map<string, number>();
  for (const { compositeId, quantity } of lines)
    quantities.set(compositeId, (quantities.get(compositeId) ?? 0) + quantity);
  return [quote, ...quote.alternatives].every((option) => {
    const expected = new Map(quantities);
    for (const item of option.lines) {
      if (expected.get(item.compositeId) !== item.quantity) return false;
      expected.delete(item.compositeId);
    }
    return !expected.size;
  });
}

export type QuoteInput = z.infer<typeof quoteInput>;
export type CustomerQuote = z.infer<typeof customerQuote>;
export type CustomerLine = z.infer<typeof line>;
export type PricingConsent = z.infer<typeof pricingConsent>;
