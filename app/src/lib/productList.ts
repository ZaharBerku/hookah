import type { DocumentNode } from "graphql";
import { notFound } from "next/navigation";

import type { StorePolicy } from "@/lib/catalogRead";
import { cachedQuery } from "@/lib/server";
import {
  type InitialProductList,
  type ListFilters,
  buildListFilters,
  listKey,
  parseFilterParams,
  parseListPage
} from "@/utils/catalog/filters";
import { fetchProductPage, listSplit } from "@/utils/catalog/productPage";
import { DEFAULT_SORT, SORT_PARAM, parseSort } from "@/utils/catalog/sort";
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
      product.attributes.brand?.data?.attributes
  );

const toEntries = (searchParams: ListSearchParams = {}) =>
  Object.entries(searchParams).flatMap(([key, value]) => {
    const last = Array.isArray(value) ? value.at(-1) : value;
    return typeof last === "string" ? [[key, last] as [string, string]] : [];
  });

const PAST_LAST_PAGE = Symbol("past last page");

// The in-stock part of a split list is empty on pages past it; only an empty list or a page past the
// end of the list is stored solely for a key known before.
const listStorePolicy =
  (variables: Record<string, unknown>) =>
  (data: any): StorePolicy => {
    if (data?.products?.data?.length) return "store";
    const total = data?.products?.meta?.pagination?.total;
    const counted = data?.counted?.meta?.pagination?.total;
    return Number.isInteger(total) &&
      Number.isInteger(counted) &&
      typeof variables.start === "number" &&
      variables.start < total + counted
      ? "store"
      : "known";
  };

const loadInitialList = async ({
  locale,
  searchParams,
  query,
  timeoutMs = 3000,
  ...route
}: InitialProductListInput) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const page = parseListPage(searchParams?.page);
  const sort = query ? DEFAULT_SORT : parseSort(searchParams?.[SORT_PARAM]);
  try {
    const currentLocale = getLocale({ locale });
    const urlFilters = parseFilterParams(toEntries(searchParams));
    const filters = buildListFilters({ ...route, urlFilters });
    const projection = Object.keys(urlFilters).length > 0;
    const result = await Promise.race([
      fetchProductPage({
        run: async (query, variables) =>
          (
            await cachedQuery({
              query,
              variables,
              projection,
              storeWhen: listStorePolicy(variables)
            })
          ).data,
        locale: currentLocale,
        filters,
        page,
        query,
        split: listSplit(route.category, sort),
        sort
      }),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      })
    ]);
    if (page > 1 && result && page > result.pagination?.pageCount) {
      return PAST_LAST_PAGE;
    }
    if (!result?.pagination || !result.products?.every(isRenderable)) {
      return null;
    }
    return {
      key: listKey(currentLocale, filters, sort),
      products: result.products,
      pagination: result.pagination
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
};

export const getInitialProductList = async (
  input: InitialProductListInput
): Promise<InitialProductList | null> => {
  const list = await loadInitialList(input);
  if (list === PAST_LAST_PAGE) notFound();
  return list;
};

// Only a clean page URL is its own canonical; filtered lists point at the
// unfiltered first page.
export const canonicalListPage = (searchParams: ListSearchParams = {}) =>
  Object.keys(parseFilterParams(toEntries(searchParams))).length ||
  parseSort(searchParams[SORT_PARAM]) !== DEFAULT_SORT
    ? 1
    : parseListPage(searchParams.page);
