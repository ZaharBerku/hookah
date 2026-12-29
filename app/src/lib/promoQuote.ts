import { z } from "zod";

import { MAX_ITEM_QUANTITY, MAX_ORDER_ITEMS } from "@/utils/helpers/stock";

export const promoQuoteId = z.string().regex(/^[a-f0-9]{64}$/);
const code = z
  .string()
  .min(1)
  .max(100)
  .refine((name) => name === name.trim() && !name.includes("\0"));
const item = z.object({
  compositeId: z
    .string()
    .min(1)
    .max(200)
    .refine((id) => !id.includes("\0")),
  quantity: z.number().int().min(1).max(MAX_ITEM_QUANTITY)
});

export type PromoItem = z.infer<typeof item>;

const quantities = (items: PromoItem[]) => {
  const merged = new Map<string, number>();
  for (const { compositeId, quantity } of items) {
    merged.set(compositeId, (merged.get(compositeId) ?? 0) + quantity);
  }
  return merged;
};

export const promoRequest = z
  .object({
    name: code,
    items: z
      .array(item.strict())
      .min(1)
      .max(MAX_ORDER_ITEMS)
      .refine((items) =>
        Array.from(quantities(items).values()).every(
          (q) => q <= MAX_ITEM_QUANTITY
        )
      )
  })
  .strict();

export type PromoRequest = z.infer<typeof promoRequest>;

const kop = z.number().int().nonnegative().safe();
const costQuote = z.object({
  mode: z.literal("cost"),
  name: code,
  quoteId: promoQuoteId,
  lines: z
    .array(
      item.extend({
        unitKop: kop,
        totalKop: kop,
        status: z.enum(["cost", "fallback", "regular"])
      })
    )
    .min(1)
    .max(MAX_ORDER_ITEMS),
  goodsKop: kop,
  packingKop: kop,
  totalKop: kop,
  regularKop: kop
});

const percentQuote = z.object({
  mode: z.literal("percent"),
  promocode: z.object({
    name: code,
    discount: z.number().int().min(0).max(100),
    minAmount: z.number().finite(),
    numberOfUses: z.number().int().positive(),
    dateStart: z.string(),
    dateEnd: z.string(),
    categories: z.object({
      data: z.array(z.object({ attributes: z.object({ name: z.string() }) }))
    })
  })
});

const quote = z.discriminatedUnion("mode", [costQuote, percentQuote]);
export type PromoQuote = z.infer<typeof quote>;
export type CostQuote = z.infer<typeof costQuote>;
export type PromoLine = CostQuote["lines"][number];

export function readPromoQuote(
  value: unknown,
  request: PromoRequest
): PromoQuote | null {
  const result = quote.safeParse(value);
  if (!result.success) return null;
  const data = result.data;
  if (data.mode === "percent")
    return data.promocode.name === request.name ? data : null;
  const remaining = quantities(request.items);
  let goods = 0;
  let hasCost = false;
  for (const line of data.lines) {
    if (remaining.get(line.compositeId) !== line.quantity) return null;
    remaining.delete(line.compositeId);
    if (line.status === "cost") {
      if (!line.unitKop || line.unitKop * line.quantity !== line.totalKop)
        return null;
      hasCost = true;
    }
    goods += line.totalKop;
  }
  if (
    data.name !== request.name ||
    remaining.size ||
    goods !== data.goodsKop ||
    data.totalKop !== goods + data.packingKop ||
    goods > data.regularKop ||
    (!hasCost && (data.packingKop || goods !== data.regularKop))
  )
    return null;
  return data;
}

export const formatKop = (amount: number) =>
  amount % 100 === 0
    ? String(amount / 100)
    : (amount / 100).toFixed(2).replace(".", ",");
