import { GET_CATEGORY_MIN_PRICE_QUERY } from "@/query/schema";

import { LISTS_PAGE_TAG, markCatalogDegraded } from "@/lib/catalogRead";
import { cachedQuery } from "@/lib/server";
import { listSplit } from "@/utils/catalog/productPage";
import { calculeteAmountWithDiscount } from "@/utils/helpers/calculeteAmountWithDiscount";

type PricedProduct = {
  attributes?: { price?: number | string; discount?: number | string | null };
};

const effectivePrice = ({ attributes }: PricedProduct) => {
  const price = Number(attributes?.price);
  if (!Number.isFinite(price) || price <= 0) return undefined;
  return calculeteAmountWithDiscount(price, Number(attributes?.discount) || 0);
};

// Awaited without a deadline: on Vercel a request abandoned by a timeout race
// may never finish writing the data cache, so the price would never appear.
export const getCategoryMinPrice = async (
  category: string
): Promise<number | null> => {
  const split = listSplit(category);
  const filters = {
    category: { name: { eq: category } },
    numberOf: { gt: 0 },
    price: { gt: 0 },
    ...(split ? { not: split } : {})
  };
  try {
    const result = await cachedQuery({
      query: GET_CATEGORY_MIN_PRICE_QUERY,
      variables: {
        filters,
        discountedFilters: { ...filters, discount: { gte: 1 } }
      },
      pageTags: [LISTS_PAGE_TAG]
    });
    const prices = [
      ...(result?.data?.cheapest?.data ?? []),
      ...(result?.data?.discounted?.data ?? [])
    ]
      .map(effectivePrice)
      .filter((price): price is number => price !== undefined);
    return prices.length ? Math.min(...prices) : null;
  } catch {
    markCatalogDegraded();
    return null;
  }
};

export const categoryMetadataText = async (
  category: string,
  t: (key: string, values?: Record<string, string>) => string
) => {
  const price = await getCategoryMinPrice(category);
  if (price === null) {
    return { title: t("title"), description: t("description") };
  }
  const values = { price: String(Math.floor(price)) };
  return {
    title: t("titleWithPrice", values),
    description: t("descriptionWithPrice", values)
  };
};
