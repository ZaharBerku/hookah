import { GET_PRODUCTS_QUERY } from "@/query/schema";
import type { DocumentNode } from "graphql";

import { getClient } from "@/lib/server";
import {
  type InitialProductList,
  type ListFilters,
  buildListFilters,
  listKey,
  parseFilterParams
} from "@/utils/catalog/filters";
import { getLocale } from "@/utils/helpers";

export type ListSearchParams = Record<string, string | string[] | undefined>;

interface InitialProductListInput {
  locale: "uk" | "ru";
  searchParams?: ListSearchParams;
  query?: DocumentNode;
  category?: string | null;
  type?: string | null;
  brandSlug?: string | null;
  defaultFilter?: ListFilters;
  timeoutMs?: number;
}

const toEntries = (searchParams: ListSearchParams = {}) =>
  Object.entries(searchParams).flatMap(([key, value]) => {
    const last = Array.isArray(value) ? value.at(-1) : value;
    return typeof last === "string" ? [[key, last] as [string, string]] : [];
  });

export const getInitialProductList = async ({
  locale,
  searchParams,
  query = GET_PRODUCTS_QUERY,
  timeoutMs = 3000,
  ...route
}: InitialProductListInput): Promise<InitialProductList | null> => {
  const currentLocale = getLocale({ locale });
  const filters = buildListFilters({
    ...route,
    urlFilters: parseFilterParams(toEntries(searchParams))
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      getClient().query({
        query,
        variables: { locale: currentLocale, filters }
      }),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      })
    ]);
    const products = result?.data?.products;
    if (!products?.data || !products.meta?.pagination) return null;
    return {
      key: listKey(currentLocale, filters),
      products: products.data,
      pagination: products.meta.pagination
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
};
