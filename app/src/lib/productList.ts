import type { DocumentNode } from "graphql";

import { cachedQuery } from "@/lib/server";
import {
  type InitialProductList,
  type ListFilters,
  buildListFilters,
  listKey,
  parseFilterParams
} from "@/utils/catalog/filters";
import { fetchProductPage, listSplit } from "@/utils/catalog/productPage";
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

const isRenderable = (product: any) =>
  Boolean(
    product?.attributes?.category?.data?.attributes &&
      product.attributes.brand?.data?.attributes &&
      product.attributes.previewImage?.data?.attributes
  );

const toEntries = (searchParams: ListSearchParams = {}) =>
  Object.entries(searchParams).flatMap(([key, value]) => {
    const last = Array.isArray(value) ? value.at(-1) : value;
    return typeof last === "string" ? [[key, last] as [string, string]] : [];
  });

export const getInitialProductList = async ({
  locale,
  searchParams,
  query,
  timeoutMs = 3000,
  ...route
}: InitialProductListInput): Promise<InitialProductList | null> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const currentLocale = getLocale({ locale });
    const filters = buildListFilters({
      ...route,
      urlFilters: parseFilterParams(toEntries(searchParams))
    });
    const result = await Promise.race([
      fetchProductPage({
        run: async (query, variables) =>
          (await cachedQuery({ query, variables })).data,
        locale: currentLocale,
        filters,
        query,
        split: listSplit(route.category)
      }),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      })
    ]);
    if (!result?.pagination || !result.products?.every(isRenderable)) {
      return null;
    }
    return {
      key: listKey(currentLocale, filters),
      products: result.products,
      pagination: result.pagination
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
};
