import type { DocumentNode } from "graphql";
import { notFound, permanentRedirect } from "next/navigation";

import {
  type StorePolicy,
  PROMO_LIST_PAGE_TAGS,
  listPageTags,
  markCatalogDegraded
} from "@/lib/catalogRead";
import { describeRejection, isRejectedQuery } from "@/lib/rejectedQuery";
import { cachedQuery } from "@/lib/server";
import { withTimeout } from "@/lib/withTimeout";
import {
  DISCOUNT_LIST_FILTER,
  PROMO_LIST_FILTER,
  type InitialProductList,
  type LandingFilter,
  type ListFilters,
  PAGE_PARAM,
  buildListFilters,
  listKey,
  parseFilterParams,
  parseListPage,
  sameFilters
} from "@/utils/catalog/filters";
import { lastPageHref } from "@/utils/catalog/pageHref";
import {
  type ProductPage,
  fetchProductPage,
  leadsCheapest,
  listPageSize,
  listSplit,
  mixesBrands
} from "@/utils/catalog/productPage";
import { DEFAULT_SORT, SORT_PARAM, parseSort } from "@/utils/catalog/sort";
import { getLocale } from "@/utils/helpers";

export type ListSearchParams = Record<string, string | string[] | undefined>;

interface InitialProductListInput {
  locale: "uk" | "ru";
  searchParams?: ListSearchParams;
  query?: DocumentNode;
  category?: string | null;
  type?: string | null;
  subtype?: string | null;
  brandSlug?: string | null;
  defaultFilter?: ListFilters;
  landing?: LandingFilter | null;
  timeoutMs?: number;
  // The listing's own path without the locale; a page past its end then moves to the last page.
  path?: string;
}

type InitialListRoute = Pick<
  InitialProductListInput,
  "defaultFilter" | "landing"
>;

export const isRenderable = (product: any) =>
  Boolean(
    product?.attributes?.category?.data?.attributes &&
      product.attributes.brand?.data?.attributes
  );

const toEntries = (searchParams: ListSearchParams = {}) =>
  Object.entries(searchParams).flatMap(([key, value]) => {
    const last = Array.isArray(value) ? value.at(-1) : value;
    return typeof last === "string" ? [[key, last] as [string, string]] : [];
  });

export const CLIENT_LIST_TIMEOUT_MS = 3000;

// Next passes the same searchParams object when it renders metadata again for an error.
const requestDeadlines = new WeakMap<ListSearchParams, number>();

export const listingReadBudget = (searchParams: ListSearchParams = {}) => {
  const clientFallback = Object.keys(searchParams).some(
    (key) => key !== PAGE_PARAM
  );
  const now = Date.now();
  const deadline =
    requestDeadlines.get(searchParams) ??
    now + (clientFallback ? CLIENT_LIST_TIMEOUT_MS : 40_000);
  requestDeadlines.set(searchParams, deadline);
  return { clientFallback, timeoutMs: Math.max(0, deadline - now) };
};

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

const ROUTE_FIELDS = ["category", "type", "brand"];

// A default or landing filter on these fields replaces the route's own, so the route no longer names the list.
export const ownsRoute = ({ defaultFilter = {}, landing }: InitialListRoute) =>
  !ROUTE_FIELDS.some(
    (field) => field in defaultFilter || landing?.field.split(".")[0] === field
  );

const isPromoList = ({
  category,
  type,
  subtype,
  brandSlug,
  landing,
  defaultFilter
}: Omit<InitialProductListInput, "locale" | "searchParams">) =>
  !category &&
  !type &&
  !subtype &&
  !brandSlug &&
  !landing &&
  defaultFilter &&
  (sameFilters(defaultFilter, PROMO_LIST_FILTER) ||
    sameFilters(defaultFilter, DISCOUNT_LIST_FILTER));

export const getInitialProductList = async ({
  locale,
  searchParams,
  query,
  timeoutMs,
  path,
  ...route
}: InitialProductListInput): Promise<InitialProductList | null> => {
  const budget = listingReadBudget(searchParams);
  const page = parseListPage(searchParams?.[PAGE_PARAM]);
  const sort = query ? DEFAULT_SORT : parseSort(searchParams?.[SORT_PARAM]);
  const currentLocale = getLocale({ locale });
  const urlFilters = parseFilterParams(toEntries(searchParams));
  const filters = buildListFilters({ ...route, urlFilters });
  const projection = Object.keys(urlFilters).length > 0;
  const pageSize = listPageSize(route.category);
  const pageTags =
    !projection && isPromoList(route)
      ? PROMO_LIST_PAGE_TAGS
      : listPageTags(query || projection || !ownsRoute(route) ? {} : route);
  let result: ProductPage;
  try {
    result = await withTimeout(
      fetchProductPage({
        run: async (query, variables) =>
          (
            await cachedQuery({
              query,
              variables,
              projection,
              pageTags,
              storeWhen: listStorePolicy(variables)
            })
          ).data,
        locale: currentLocale,
        filters,
        page,
        pageSize,
        query,
        split: listSplit(route.category, sort),
        sort,
        mixBrands: !query && mixesBrands(route.category, sort, filters),
        leadCheapest: leadsCheapest(route.category, sort)
      }),
      timeoutMs ?? budget.timeoutMs,
      "Strapi product listing timed out"
    );
    if (!result.pagination || !Array.isArray(result.products)) {
      throw new Error("Strapi returned an incomplete product listing");
    }
  } catch (error) {
    // A Strapi without the landing's field rejects its filter: nothing matches.
    if (!route.landing || !isRejectedQuery(error)) {
      if (timeoutMs !== undefined || budget.clientFallback) {
        markCatalogDegraded();
        return null;
      }
      throw error;
    }
    const { field, value } = route.landing;
    console.warn(
      `Strapi rejected the landing filter ${field}=${value} (${describeRejection(error)}); listing it as empty`
    );
    markCatalogDegraded();
    result = {
      products: [],
      pagination: { page, pageSize, pageCount: 0, total: 0 }
    };
  }
  const { pageCount } = result.pagination;
  if (page > 1 && page > pageCount) {
    if (!path) notFound();
    permanentRedirect(
      lastPageHref(currentLocale, path, searchParams, pageCount)
    );
  }
  if (!result.products.length) markCatalogDegraded();
  if (!result.products.every(isRenderable)) {
    markCatalogDegraded();
    return null;
  }
  return {
    key: listKey(currentLocale, filters, sort),
    products: result.products,
    pagination: result.pagination
  };
};

// Only a clean page URL is its own canonical; filtered lists point at the
// unfiltered first page.
export const canonicalListPage = (searchParams: ListSearchParams = {}) =>
  Object.keys(parseFilterParams(toEntries(searchParams))).length ||
  parseSort(searchParams[SORT_PARAM]) !== DEFAULT_SORT
    ? 1
    : parseListPage(searchParams[PAGE_PARAM]);
