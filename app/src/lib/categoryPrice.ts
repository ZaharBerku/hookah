import {
  CATEGORY_PRICE_PAGE_SIZE,
  GET_CATEGORY_DISCOUNTED_PRICES_QUERY,
  GET_CATEGORY_MIN_PRICE_QUERY
} from "@/query/schema";
import { print } from "graphql";

import {
  confirmCatalogFill,
  listPageTags,
  markCatalogDegraded
} from "@/lib/catalogRead";
import { cachedCatalog, fetchCatalogData } from "@/lib/server";
import { listSplit } from "@/utils/catalog/productPage";
import {
  calculeteAmountWithDiscount,
  effectiveDiscount
} from "@/utils/helpers/calculeteAmountWithDiscount";

const CATEGORY_TITLE_LIMIT = 65;
const MAX_PRICE_PAGES = 100;

type PricedProduct = {
  attributes: { price: number | string; discount?: number | string | null };
};
type PriceRange = { min: number; max: number | null };
type PriceScope = { subtype?: string; withShafts?: boolean };
type PriceFilters = {
  discountedFilters: Record<string, unknown>;
  undiscountedFilters: Record<string, unknown>;
};

const basePrice = (product?: PricedProduct) => {
  const price = Number(product?.attributes?.price);
  return Number.isFinite(price) && price >= 1 ? price : undefined;
};

const readPriceRange = async (
  filters: PriceFilters,
  signal: AbortSignal
): Promise<PriceRange | null> => {
  const { cheapest, priciest, discounted } = await fetchCatalogData(
    GET_CATEGORY_MIN_PRICE_QUERY,
    { ...filters, page: 1 },
    signal
  );
  const total = discounted.meta.pagination.total;
  if (
    !Number.isSafeInteger(total) ||
    total < 0 ||
    total > MAX_PRICE_PAGES * CATEGORY_PRICE_PAGE_SIZE
  ) {
    throw new Error("Invalid discounted product count");
  }

  const low = basePrice(cheapest.data[0]);
  const high = basePrice(priciest?.data?.[0]);
  let min = low ?? Infinity;
  let max = high ?? -Infinity;
  if ((cheapest.data.length && !low) || (high && max < min)) {
    throw new Error("Inconsistent regular prices");
  }

  // Base prices do not determine either endpoint once discounts differ.
  const pages = Math.max(1, Math.ceil(total / CATEGORY_PRICE_PAGE_SIZE));
  let batch = discounted;
  for (let page = 1; page <= pages; page++) {
    if (page > 1) {
      batch = (
        await fetchCatalogData(
          GET_CATEGORY_DISCOUNTED_PRICES_QUERY,
          { discountedFilters: filters.discountedFilters, page },
          signal
        )
      ).discounted;
    }
    const offset = (page - 1) * CATEGORY_PRICE_PAGE_SIZE;
    const expected = Math.min(total - offset, CATEGORY_PRICE_PAGE_SIZE);
    const { pagination } = batch.meta;
    if (
      pagination.page !== page ||
      pagination.total !== total ||
      !Array.isArray(batch.data) ||
      batch.data.length !== expected
    ) {
      throw new Error("Incomplete discounted product list");
    }
    for (const product of batch.data) {
      const price = basePrice(product);
      const discount = effectiveDiscount(product.attributes);
      if (!price || !Number.isFinite(discount) || discount < 1) {
        throw new Error("Invalid discounted product");
      }
      const amount = calculeteAmountWithDiscount(price, discount);
      if (amount < 1) continue;
      min = Math.min(min, amount);
      max = Math.max(max, amount);
    }
  }
  if (pages > 1 && !(await confirmCatalogFill(signal))) {
    throw new Error("Catalog changed while reading discounted prices");
  }
  if (min === Infinity) return null;
  return { min, max: low && !high ? null : max };
};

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
    price: { gte: 1 },
    ...(split ? { not: split } : {})
  };
  const variables = {
    discountedFilters: { ...filters, discount: { gte: 1 } },
    undiscountedFilters: {
      ...filters,
      or: [{ discount: { null: true } }, { discount: { lt: 1 } }]
    }
  };
  try {
    const range = await cachedCatalog(
      [
        print(GET_CATEGORY_MIN_PRICE_QUERY),
        print(GET_CATEGORY_DISCOUNTED_PRICES_QUERY),
        JSON.stringify(variables)
      ],
      (signal) => readPriceRange(variables, signal),
      {
        pageTags: listPageTags({ category, type, brandSlug }),
        storeWhen: (value) => {
          if (!value) return "known";
          return value.max === null ? "skip" : "store";
        }
      }
    );
    if (range?.max === null) markCatalogDegraded();
    return range;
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
  const title = t("titleWithPrice", values);
  return {
    title: title.length <= CATEGORY_TITLE_LIMIT ? title : t("title"),
    description:
      withRange && max !== null && max > min
        ? t("descriptionWithRange", { min: String(min), max: String(max) })
        : t("descriptionWithPrice", values)
  };
};
