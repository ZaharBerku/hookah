import { GET_CATEGORY_MIN_PRICE_QUERY } from "@/query/schema";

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

// The lowest price a visitor pays today in a category, discounts included.
// Hookah shafts are left out so the hookah category quotes a whole hookah.
export const getCategoryMinPrice = async (
  category: string,
  timeoutMs = 2000
): Promise<number | null> => {
  const split = listSplit(category);
  const filters = {
    category: { name: { eq: category } },
    numberOf: { gt: 0 },
    price: { gt: 0 },
    ...(split ? { not: split } : {})
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      cachedQuery({
        query: GET_CATEGORY_MIN_PRICE_QUERY,
        variables: {
          filters,
          discountedFilters: { ...filters, discount: { gt: 0 } }
        }
      }),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      })
    ]);
    const prices = [
      ...(result?.data?.cheapest?.data ?? []),
      ...(result?.data?.discounted?.data ?? [])
    ]
      .map(effectivePrice)
      .filter((price): price is number => price !== undefined);
    return prices.length ? Math.min(...prices) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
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
  const values = { price: String(price) };
  return {
    title: t("titleWithPrice", values),
    description: t("descriptionWithPrice", values)
  };
};
