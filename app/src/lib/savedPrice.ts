import {
  PRICE_BETWEEN,
  PRICE_FROM,
  parseFilterParams,
  priceRangeValue
} from "@/utils/catalog/filters";

const PREFIX = "listingPrice::";

export const pricePart = (search: URLSearchParams) => {
  for (const name of [PRICE_BETWEEN, PRICE_FROM]) {
    const part = new URLSearchParams({ [name]: search.get(name) ?? "" });
    const price = parseFilterParams(part).price as Record<string, unknown>;
    if (part.get(name) && priceRangeValue(price, Infinity)) {
      return part.toString();
    }
  }
  return "";
};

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
