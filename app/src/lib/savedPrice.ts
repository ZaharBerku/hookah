import {
  PRICE_BETWEEN,
  PRICE_FROM,
  parseFilterParams,
  priceRangeValue
} from "@/utils/catalog/filters";

const PREFIX = "listingPrice::";

const validPrice = (name: string, value: string | null) => {
  if (!value) return "";
  const part = new URLSearchParams([[name, value]]);
  const price = parseFilterParams(part).price as Record<string, unknown>;
  return priceRangeValue(price, Infinity) ? part.toString() : "";
};

export const pricePart = (search: URLSearchParams) =>
  validPrice(PRICE_BETWEEN, search.get(PRICE_BETWEEN)) ||
  validPrice(PRICE_FROM, search.get(PRICE_FROM));

export const savePrice = (path: string, search: URLSearchParams) => {
  try {
    const price = pricePart(search);
    if (price) window.sessionStorage.setItem(PREFIX + path, price);
    else window.sessionStorage.removeItem(PREFIX + path);
  } catch {
    /* sessionStorage may be unavailable */
  }
};

export const readSavedPrice = (path: string) => {
  try {
    const saved = window.sessionStorage.getItem(PREFIX + path);
    return saved ? pricePart(new URLSearchParams(saved)) : "";
  } catch {
    return "";
  }
};
