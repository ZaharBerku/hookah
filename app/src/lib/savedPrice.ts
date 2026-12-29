import {
  PRICE_BETWEEN,
  PRICE_FROM,
  parseFilterParams
} from "@/utils/catalog/filters";

const PREFIX = "listingPrice::";

const isPrice = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

// Only what the price filter writes itself: two limits in order, or a lower limit alone.
const validPrice = (name: string, value: string | undefined) => {
  if (!value) return "";
  const part = new URLSearchParams([[name, value]]);
  const { between, gte } = (parseFilterParams(part).price ?? {}) as {
    between?: unknown;
    gte?: unknown;
  };
  const valid =
    name === PRICE_BETWEEN
      ? Array.isArray(between) &&
        between.length === 2 &&
        between.every(isPrice) &&
        between[0] <= between[1]
      : isPrice(gte) && gte > 0;
  return valid ? part.toString() : "";
};

// The listing reads the last of a repeated parameter.
export const pricePart = (search: URLSearchParams) =>
  validPrice(PRICE_BETWEEN, search.getAll(PRICE_BETWEEN).at(-1)) ||
  validPrice(PRICE_FROM, search.getAll(PRICE_FROM).at(-1));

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
