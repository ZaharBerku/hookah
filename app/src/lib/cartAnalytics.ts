import type { CartPricing } from "@/stores/cartPricing";
import type { CartPromo } from "@/stores/cartPromo";

import type { Companion } from "@/lib/companionProducts";
import type { OrderReceipt, OrderReceiptItem } from "@/lib/orderReceipt";
import {
  type AnalyticsItem,
  trackCommerceEvent,
  trackPartList,
  type AddSurface,
  type CheckoutEntry
} from "@/lib/storefrontAnalytics";
import { packWeightVariant } from "@/utils/catalog/packWeightVariant";
import {
  calculeteAmountWithDiscount,
  cartLineDiscount
} from "@/utils/helpers/calculeteAmountWithDiscount";

export type CartFacts = {
  cart: { attributes?: any }[];
  selectedProducts: Record<string, { quantity?: unknown; attributes?: any }>;
  promocode?: unknown;
  personal?: Pick<CartPricing, "active" | "blocked" | "quote">;
  promo?: Pick<CartPromo, "blocked" | "cost" | "withCheckedAddition">;
};

type Line = { item: AnalyticsItem; total: number };

const nonEmpty = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

const finite = (value: unknown) =>
  typeof value === "number" || (nonEmpty(value) && !isNaN(Number(value)))
    ? Number(value)
    : NaN;

const categoryOf = (attributes: any) => {
  const name = attributes?.category?.data?.attributes?.name;
  return nonEmpty(name) ? name : undefined;
};

const brandOf = (attributes: any) => {
  const name = attributes?.brand?.data?.attributes?.name;
  return nonEmpty(name) ? name.trim() : undefined;
};

type FieldReader = typeof brandOf;

/** Colour for hookahs and accessories, pack weight for tobacco. */
export const itemVariantOf = (attributes: any): string | undefined => {
  if (nonEmpty(attributes?.itemVariant)) return attributes.itemVariant;
  const infos = Array.isArray(attributes?.additionalInfo)
    ? attributes.additionalInfo
    : [];
  const color = infos.find((info: any) => info?.colors)?.colors?.data?.[0]
    ?.attributes?.name;
  if (nonEmpty(color)) return color.trim();
  const parts = Array.isArray(attributes?.product) ? attributes.product : [];
  return packWeightVariant(
    parts.find((part: any) => part?.weight)?.weight?.data?.attributes?.size
  );
};

const firstOf = (sources: unknown[], read: FieldReader) =>
  sources.map(read).find((value) => value !== undefined);

const productFields = (sources: unknown[]) => {
  const item_brand = firstOf(sources, brandOf);
  const item_category = firstOf(sources, categoryOf);
  const item_variant = firstOf(sources, itemVariantOf);
  return {
    ...(item_brand && { item_brand }),
    ...(item_category && { item_category }),
    ...(item_variant && { item_variant })
  };
};

const catalogRow = (cart: CartFacts, compositeId: string) =>
  cart.cart.find((row) => row?.attributes?.compositeId === compositeId)
    ?.attributes;

const quantityOf = (cart: CartFacts, compositeId: string) => {
  const quantity = Number(cart.selectedProducts[compositeId]?.quantity);
  return Number.isInteger(quantity) && quantity > 0 ? quantity : 0;
};

function lineOf(
  cart: CartFacts,
  compositeId: string,
  quantity: number,
  attributes = catalogRow(cart, compositeId) ??
    cart.selectedProducts[compositeId]?.attributes
): Line | null {
  const listPrice = finite(attributes?.price);
  const discount = finite(cartLineDiscount(attributes, cart.promocode) ?? 0);
  if (
    !nonEmpty(compositeId) ||
    !nonEmpty(attributes?.name) ||
    !Number.isFinite(listPrice) ||
    listPrice < 0 ||
    !(discount >= 0 && discount <= 100) ||
    !Number.isInteger(quantity) ||
    quantity <= 0
  ) {
    return null;
  }
  if (cart.personal?.blocked) return null;
  const quoted = (
    cart.personal?.active ? cart.personal.quote : cart.promo?.cost
  )?.lines.find((line) => line.compositeId === compositeId);
  if (
    cart.personal?.active &&
    (!quoted ||
      quoted.quantity !== quantityOf(cart, compositeId) ||
      !Number.isSafeInteger(quoted.unitKop) ||
      quoted.unitKop < 0)
  )
    return null;
  const price = quoted
    ? quoted.unitKop / 100
    : calculeteAmountWithDiscount(listPrice, discount);
  return {
    item: {
      item_id: compositeId,
      item_name: attributes.name,
      ...productFields([
        attributes,
        catalogRow(cart, compositeId),
        cart.selectedProducts[compositeId]?.attributes
      ]),
      price,
      quantity
    },
    total:
      quoted?.quantity === quantity
        ? ("lineKop" in quoted ? quoted.lineKop : quoted.totalKop) / 100
        : quoted && ("lineKop" in quoted || quoted.status === "cost")
          ? (quoted.unitKop * quantity) / 100
          : Math.floor(price * quantity)
  };
}

const basketOf = (lines: Line[]) => ({
  currency: "UAH" as const,
  value: lines.reduce((sum, { total }) => sum + total, 0),
  items: lines.map(({ item }) => item)
});

function reportAddition(
  cart: CartFacts,
  compositeId: string,
  added: number,
  surface: AddSurface,
  attributes?: any,
  companion?: { index: number; list: CompanionList }
) {
  if (added <= 0) return;
  const send = (quantity: number) => {
    const line = lineOf(
      cart,
      compositeId,
      quantity,
      cart.promo?.cost || cart.promocode ? undefined : attributes
    );
    if (!line) return;
    trackCommerceEvent("add_to_cart", {
      ...basketOf([line]),
      add_surface: surface,
      ...(companion && {
        items: [{ ...line.item, index: companion.index }],
        item_list_id: companion.list
      })
    });
  };
  try {
    if (cart.promo && (surface === "cart_page" || surface === "mini_cart")) {
      cart.promo.withCheckedAddition(compositeId, added, send);
    } else {
      send(added);
    }
  } catch {
    // Analytics never blocks the cart.
  }
}

export function changeCartQuantity(
  cart: CartFacts,
  compositeId: string,
  change: () => void,
  surface: AddSurface,
  attributes?: any
) {
  const before = quantityOf(cart, compositeId);
  change();
  reportAddition(
    cart,
    compositeId,
    quantityOf(cart, compositeId) - before,
    surface,
    attributes
  );
}

export const cartQuantity = quantityOf;

export function reportQuantitySince(
  cart: CartFacts,
  compositeId: string,
  before: number,
  surface: AddSurface
) {
  reportAddition(
    cart,
    compositeId,
    quantityOf(cart, compositeId) - before,
    surface
  );
}

const ENTRY_TTL_MS = 60_000;
let pendingEntry: { entry: CheckoutEntry; at: number } | undefined;

/** Labels the next checkout mount; a modified click opens another document. */
export function markCheckoutEntry(
  entry: Exclude<CheckoutEntry, "direct">,
  event?: {
    button?: number;
    metaKey?: boolean;
    ctrlKey?: boolean;
    shiftKey?: boolean;
    altKey?: boolean;
  }
) {
  if (
    event &&
    (event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey)
  ) {
    return;
  }
  pendingEntry = { entry, at: Date.now() };
}

export function takeCheckoutEntry(): CheckoutEntry {
  const pending = pendingEntry;
  pendingEntry = undefined;
  return pending && Date.now() - pending.at < ENTRY_TTL_MS
    ? pending.entry
    : "direct";
}

export function trackCheckoutEntry(cart: CartFacts, entry: CheckoutEntry) {
  try {
    if (cart.promo?.blocked || cart.personal?.blocked) return;
    const quote = cart.personal?.quote ?? cart.promo?.cost;
    if (quote?.totalKop === null) return;
    const lines = Object.keys(cart.selectedProducts)
      .map((compositeId) =>
        lineOf(cart, compositeId, quantityOf(cart, compositeId))
      )
      .filter((line): line is Line => line !== null);
    if (lines.length) {
      trackCommerceEvent("begin_checkout", {
        ...basketOf(lines),
        ...(quote && { value: quote.totalKop / 100 }),
        checkout_entry: entry
      });
    }
  } catch {
    // Analytics never blocks the checkout.
  }
}

const PURCHASES_KEY = "hookah.ga4.purchases";
const PURCHASE_MEMORY_MS = 2 * 24 * 60 * 60 * 1000;
const PURCHASE_MEMORY_SIZE = 20;
const sentPurchases = new Set<string>();

export function readReceipt(value: unknown): OrderReceipt | null {
  if (!value || typeof value !== "object") return null;
  const receipt = value as Record<string, unknown>;
  if (
    (receipt.packingState !== undefined &&
      (!["none", "fixed", "final"].includes(String(receipt.packingState)) ||
        typeof receipt.goodsKop !== "number" ||
        !Number.isSafeInteger(receipt.goodsKop) ||
        receipt.goodsKop < 0 ||
        typeof receipt.packingKop !== "number" ||
        !Number.isSafeInteger(receipt.packingKop) ||
        receipt.packingKop < 0 ||
        (receipt.packingState === "none" && receipt.packingKop !== 0) ||
        !Number.isSafeInteger(receipt.totalKop) ||
        receipt.totalKop !== receipt.goodsKop + receipt.packingKop ||
        receipt.totalKop / 100 !== receipt.value)) ||
    !nonEmpty(receipt.transaction_id) ||
    receipt.currency !== "UAH" ||
    typeof receipt.value !== "number" ||
    !Number.isFinite(receipt.value) ||
    receipt.value < 0 ||
    !Array.isArray(receipt.items) ||
    !receipt.items.length
  ) {
    return null;
  }
  const items: OrderReceiptItem[] = [];
  for (const raw of receipt.items) {
    const item = (raw ?? {}) as Record<string, unknown>;
    if (
      !nonEmpty(item.item_id) ||
      !nonEmpty(item.item_name) ||
      typeof item.price !== "number" ||
      !Number.isFinite(item.price) ||
      item.price < 0 ||
      !Number.isInteger(item.quantity) ||
      (item.quantity as number) <= 0
    ) {
      return null;
    }
    items.push({
      item_id: item.item_id,
      item_name: item.item_name,
      ...(nonEmpty(item.item_category) && {
        item_category: item.item_category
      }),
      price: item.price,
      quantity: item.quantity as number
    });
  }
  return {
    transaction_id: receipt.transaction_id,
    currency: "UAH",
    value: receipt.value,
    items
  };
}

function claimPurchase(transactionId: string) {
  if (sentPurchases.has(transactionId)) return false;
  sentPurchases.add(transactionId);
  try {
    const now = Date.now();
    const parsed = JSON.parse(
      window.localStorage.getItem(PURCHASES_KEY) || "{}"
    );
    const recent = Object.entries(
      parsed && typeof parsed === "object" ? parsed : {}
    ).filter(
      ([, at]) => typeof at === "number" && now - at < PURCHASE_MEMORY_MS
    ) as [string, number][];
    if (recent.some(([id]) => id === transactionId)) return false;
    recent.push([transactionId, now]);
    window.localStorage.setItem(
      PURCHASES_KEY,
      JSON.stringify(Object.fromEntries(recent.slice(-PURCHASE_MEMORY_SIZE)))
    );
  } catch {
    // Without storage this document still remembers the transaction.
  }
  return true;
}

/** Uses the submitted cart even when the purchase claim finishes after checkout. */
export function trackPurchase(serverReceipt: unknown, cart: CartFacts) {
  try {
    const receipt = readReceipt(serverReceipt);
    if (!receipt || !claimPurchase(receipt.transaction_id)) return;
    trackCommerceEvent("purchase", {
      ...receipt,
      items: receipt.items.map((item) => ({
        ...productFields([
          catalogRow(cart, item.item_id),
          cart.selectedProducts[item.item_id]?.attributes
        ]),
        ...item
      }))
    });
  } catch {
    // Analytics never blocks the order confirmation.
  }
}

/** Product page view at the shelf price, without a cart promocode. */
export function trackProductView(attributes: any) {
  try {
    const line = lineOf(
      { cart: [], selectedProducts: {} },
      attributes?.compositeId,
      1,
      attributes
    );
    if (line) trackCommerceEvent("view_item", basketOf([line]));
  } catch {
    // Analytics never blocks the product page.
  }
}

export type CompanionList = "companions_cart" | "companions_cart_page";

const COMPANION_SURFACES: Record<CompanionList, AddSurface> = {
  companions_cart: "mini_cart",
  companions_cart_page: "cart_page"
};

type CompanionItem = Pick<Companion, "compositeId" | "name" | "price"> & {
  category?: string;
  discount: number | null;
};

export function trackCompanionImpression(
  items: CompanionItem[],
  list: CompanionList = "companions_cart"
) {
  try {
    trackPartList(
      "view_item_list",
      items.map((item, index) => ({
        item_id: item.compositeId,
        item_name: item.name,
        index
      })),
      list,
      { posthog: true }
    );
  } catch {
    // Analytics never blocks the cart.
  }
}

export function trackCompanionSelect(
  item: CompanionItem,
  index: number,
  list: CompanionList = "companions_cart"
) {
  try {
    trackPartList(
      "select_item",
      [{ item_id: item.compositeId, item_name: item.name, index }],
      list,
      { posthog: true }
    );
  } catch {
    // Analytics never blocks navigation.
  }
}

export function trackCompanionAdd(
  cart: CartFacts,
  item: CompanionItem,
  index: number,
  list: CompanionList = "companions_cart"
) {
  reportAddition(
    cart,
    item.compositeId,
    1,
    COMPANION_SURFACES[list],
    {
      ...item,
      category: { data: { attributes: { name: item.category } } }
    },
    { index, list }
  );
}
