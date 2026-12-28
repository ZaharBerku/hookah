import {
  PRICE_BETWEEN,
  PRICE_FROM,
  parseFilterParams,
  priceRangeValue
} from "@/utils/catalog/filters";

const PREFIX = "listingPrice::";
const PRICE_PARAMS = [PRICE_BETWEEN, PRICE_FROM];

export const pricePart = (search: URLSearchParams) => {
  const price = new URLSearchParams();
  for (const name of PRICE_PARAMS) {
    const value = search.get(name);
    if (value) price.set(name, value);
  }
  const range = priceRangeValue(
    parseFilterParams(price).price as { between?: unknown; gte?: unknown },
    Infinity
  );
  return range ? price.toString() : "";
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
