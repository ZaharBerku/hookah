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
  // The listing reads the last of several lower limits, and the filter writes one.
  if (!value || (name === PRICE_FROM && value.includes(","))) return "";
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

const isNumber = (value: unknown) => typeof value === "number";

// The listing reads the last of a repeated parameter. The filter writes one price condition, so an
// address where the listing reads a number from more than one is not saved.
export const pricePart = (search: URLSearchParams) => {
  const conditions = Object.values(parseFilterParams(search).price ?? {});
  const read = conditions.filter((value) => [value].flat().some(isNumber));
  if (read.length > 1) return "";
  return (
    validPrice(PRICE_BETWEEN, search.getAll(PRICE_BETWEEN).at(-1)) ||
    validPrice(PRICE_FROM, search.getAll(PRICE_FROM).at(-1))
  );
};

export const savePrice = (path: string, search: URLSearchParams) => {
  const price = pricePart(search);
  if (!price) return;
  try {
    window.sessionStorage.setItem(PREFIX + path, price);
  } catch {
    /* sessionStorage may be unavailable */
  }
};

export const forgetPrice = (path: string) => {
  try {
    window.sessionStorage.removeItem(PREFIX + path);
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
