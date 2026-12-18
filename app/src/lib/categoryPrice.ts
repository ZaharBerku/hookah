import { GET_CATEGORY_MIN_PRICE_QUERY } from "@/query/schema";

import { LISTS_PAGE_TAG, markCatalogDegraded } from "@/lib/catalogRead";
import { cachedQuery } from "@/lib/server";
import { listSplit } from "@/utils/catalog/productPage";
import {
  calculeteAmountWithDiscount,
  effectiveDiscount
} from "@/utils/helpers/calculeteAmountWithDiscount";

type PricedProduct = {
  attributes?: { price?: number | string; discount?: number | string | null };
};

const effectivePrice = ({ attributes }: PricedProduct, category: string) => {
  const price = Number(attributes?.price);
  if (!Number.isFinite(price) || price <= 0) return undefined;
  return calculeteAmountWithDiscount(
    price,
    effectiveDiscount(attributes, category)
  );
};

type PriceRange = { min: number; max: number | null };

const pricesOf = (
  category: string,
  ...lists: (PricedProduct[] | undefined)[]
) =>
  lists
    .flatMap((list) => list ?? [])
    .map((product) => effectivePrice(product, category))
    .filter((price): price is number => price !== undefined);

type PriceScope = { subtype?: string; withShafts?: boolean };

// Awaited without a deadline: on Vercel a request abandoned by a timeout race
// may never finish writing the data cache, so the price would never appear.
export const getCategoryPriceRange = async (
  category: string,
  brandSlug?: string,
  type?: string,
  { subtype, withShafts = false }: PriceScope = {}
): Promise<PriceRange | null> => {
  const split = withShafts ? undefined : listSplit(category);
  const filters = {
    category: { name: { eq: category } },
    ...(brandSlug ? { brand: { slug: { eq: brandSlug } } } : {}),
    ...(type ? { type: { slugType: { eq: type } } } : {}),
    ...(subtype ? { subtype: { slug: { eq: subtype } } } : {}),
    numberOf: { gt: 0 },
    price: { gt: 0 },
    ...(split ? { not: split } : {})
  };
  try {
    const result = await cachedQuery({
      query: GET_CATEGORY_MIN_PRICE_QUERY,
      variables: {
        filters,
        discountedFilters: { ...filters, discount: { gte: 1 } },
        undiscountedFilters: {
          ...filters,
          or: [{ discount: { null: true } }, { discount: { lt: 1 } }]
        }
      },
      pageTags: [LISTS_PAGE_TAG]
    });
    const data = result?.data;
    const lowest = pricesOf(
      category,
      data?.cheapest?.data,
      data?.discounted?.data
    );
    if (!lowest.length) return null;
    const highest = pricesOf(
      category,
      data?.priciest?.data,
      data?.priciestDiscounted?.data
    );
    return {
      min: Math.min(...lowest),
      max: highest.length ? Math.max(...highest) : null
    };
  } catch {
    markCatalogDegraded();
    return null;
  }
};

export const getCategoryMinPrice = async (
  category: string,
  brandSlug?: string,
  type?: string,
  scope?: PriceScope
): Promise<number | null> =>
  (await getCategoryPriceRange(category, brandSlug, type, scope))?.min ?? null;

export const categoryMetadataText = async (
  category: string,
  t: (key: string, values?: Record<string, string>) => string,
  { withRange = false, type }: { withRange?: boolean; type?: string } = {}
) => {
  const range = await getCategoryPriceRange(category, undefined, type);
  if (range === null) {
    return { title: t("title"), description: t("description") };
  }
  const min = Math.floor(range.min);
  const max = range.max === null ? null : Math.floor(range.max);
  const values = { price: String(min) };
  return {
    title: t("titleWithPrice", values),
    shortTitle: t("title"),
    description:
      withRange && max !== null && max > min
        ? t("descriptionWithRange", { min: String(min), max: String(max) })
        : t("descriptionWithPrice", values)
  };
};
