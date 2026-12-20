import type { Companion } from "@/lib/companionProducts";
import { selectCompanions } from "@/lib/companionSelection";
import { calculeteAmountWithDiscount } from "@/utils/helpers/calculeteAmountWithDiscount";

export function pickStripItems(
  items: Companion[],
  cartIds: string[],
  selfId: string,
  limit = 4
): Companion[] {
  return selectCompanions(items, [...cartIds, selfId], limit);
}

const isCompanion = (value: any): value is Companion =>
  !!value &&
  typeof value.compositeId === "string" &&
  typeof value.href === "string" &&
  typeof value.name === "string" &&
  typeof value.price === "number";

export async function fetchStripItems(
  locale: string,
  compositeId: string,
  signal?: AbortSignal
): Promise<Companion[]> {
  try {
    const response = await fetch(
      `/api/companions/${encodeURIComponent(locale)}/${encodeURIComponent(compositeId)}`,
      { signal }
    );
    if (!response.ok) return [];
    const { items } = await response.json();
    return Array.isArray(items) ? items.filter(isCompanion) : [];
  } catch {
    return [];
  }
}

export const CART_PAGE_MAX_PRICE = 300;
const CART_PAGE_SOURCES = 8;

type CompanionKind = "kalaud" | "coal" | "tongs";

export interface CartLine {
  compositeId: string;
  category?: string;
  type?: string;
}

const kindOf = (
  category?: string,
  type?: string
): CompanionKind | undefined => {
  if (category === "coal") return "coal";
  if (category !== "accessory") return;
  if (type === "kalaudi") return "kalaud";
  if (type === "shhipczi") return "tongs";
};

/** A companion href is /<locale>/<category>/<type>/... for typed categories. */
const companionType = (item: Companion) => {
  const [, , category, type] = item.href.split("/");
  return category === item.category ? type : undefined;
};

const companionKind = (item: Companion) =>
  kindOf(item.category, companionType(item));

export function cartLinesOf(
  cart: {
    cart: { attributes?: any }[];
    selectedProducts: Record<string, { attributes?: any }>;
  },
  ids: string[],
  candidates: Companion[] = []
): CartLine[] {
  return ids.map((compositeId) => {
    const attributes =
      cart.cart.find((row) => row?.attributes?.compositeId === compositeId)
        ?.attributes ?? cart.selectedProducts[compositeId]?.attributes;
    const category = attributes?.category?.data?.attributes?.name;
    if (typeof category === "string") {
      return {
        compositeId,
        category,
        type: attributes?.type?.data?.attributes?.slugType ?? undefined
      };
    }
    const known = candidates.find((item) => item.compositeId === compositeId);
    return known
      ? { compositeId, category: known.category, type: companionType(known) }
      : { compositeId };
  });
}

/** Add-ons for the whole cart: no mixes, cheap, nothing the cart already covers, essentials first. */
export function pickCartPageItems(
  items: Companion[],
  lines: CartLine[],
  limit = 4
): Companion[] {
  const inCart = new Set(lines.map(({ compositeId }) => compositeId));
  const categories = new Set(lines.map(({ category }) => category));
  const covered = new Set(
    lines.map(({ category, type }) => kindOf(category, type))
  );
  const smokes = categories.has("hookah") || categories.has("tobacco");
  const essentials: CompanionKind[] = [];
  if (smokes) essentials.push("kalaud", "coal");
  if (categories.has("hookah")) essentials.push("tongs");

  const seen = new Set<string>();
  const pool = items.filter((item) => {
    if (seen.has(item.compositeId)) return false;
    seen.add(item.compositeId);
    const kind = companionKind(item);
    return (
      !inCart.has(item.compositeId) &&
      item.category !== "tobacco" &&
      item.price > 0 &&
      calculeteAmountWithDiscount(item.price, item.discount ?? 0) <=
        CART_PAGE_MAX_PRICE &&
      !(kind && covered.has(kind))
    );
  });

  const picked: Companion[] = [];
  const pickedKinds = new Set<CompanionKind>();
  const take = (item: Companion) => {
    const kind = companionKind(item);
    if (picked.includes(item) || (kind && pickedKinds.has(kind))) return;
    if (kind) pickedKinds.add(kind);
    picked.push(item);
  };
  for (const kind of essentials) {
    const match = pool.find((item) => companionKind(item) === kind);
    if (match) take(match);
  }
  pool.forEach(take);
  return picked.slice(0, limit);
}

const cartPageCache = new Map<string, Promise<Companion[]>>();

/** Companions of the first cart items, merged in cart order; a tab asks for each product once. */
export async function fetchCartPageItems(
  locale: string,
  ids: string[]
): Promise<Companion[]> {
  const lists = await Promise.all(
    ids.slice(0, CART_PAGE_SOURCES).map((compositeId) => {
      const key = `${locale}/${compositeId}`;
      let request = cartPageCache.get(key);
      if (!request) {
        request = fetchStripItems(locale, compositeId).then((result) => {
          if (!result.length) cartPageCache.delete(key);
          return result;
        });
        cartPageCache.set(key, request);
      }
      return request;
    })
  );
  return lists.flat();
}
