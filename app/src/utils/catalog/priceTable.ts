import {
  calculeteAmountWithDiscount,
  effectiveDiscount
} from "@/utils/helpers/calculeteAmountWithDiscount";
import { isInStock } from "@/utils/helpers/stock";
import { encodePathSegments, getProductPath } from "@/utils/seo/productPath";

export interface PriceRow {
  name: string;
  href: string;
  price: number;
}

export const PRICE_TABLE_ROWS = 5;
export const PRICE_TABLE_MIN_ROWS = 2;

type PriceTableProduct = Parameters<typeof getProductPath>[0] & {
  name?: string;
  price?: number | string | null;
  discount?: number | string | null;
  numberOf?: number | string | null;
};

const priceRow = (locale: string, product: unknown): PriceRow | null => {
  const attributes = (product as { attributes?: PriceTableProduct } | null)
    ?.attributes;
  if (!attributes?.name || !isInStock(attributes.numberOf)) return null;
  const path = getProductPath(attributes);
  const price = calculeteAmountWithDiscount(
    Number(attributes.price ?? NaN),
    effectiveDiscount(attributes)
  );
  if (!path || !(price > 0)) return null;
  return {
    name: attributes.name,
    href: `/${locale}/${encodePathSegments(path)}`,
    price
  };
};

export const priceTableRows = (
  locale: string,
  products: readonly unknown[] | null | undefined
): PriceRow[] => {
  const rows = (products ?? [])
    .map((product) => priceRow(locale, product))
    .filter((row): row is PriceRow => row !== null)
    .slice(0, PRICE_TABLE_ROWS);
  return rows.length >= PRICE_TABLE_MIN_ROWS ? rows : [];
};

const KYIV = "Europe/Kyiv";

export const priceTableMonth = (locale: string, date = new Date()) => {
  const month = new Intl.DateTimeFormat(locale, {
    month: "long",
    timeZone: KYIV
  }).format(date);
  const year = new Intl.DateTimeFormat("en", {
    year: "numeric",
    timeZone: KYIV
  }).format(date);
  return `${month} ${year}`;
};
