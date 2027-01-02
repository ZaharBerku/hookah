import {
  GET_PRODUCTS_ORDER_QUERY,
  GET_PRODUCTS_QUERY,
  GET_PRODUCTS_RANGE_QUERY,
  PRODUCTS_ORDER_LIMIT
} from "@/query/schema";
import type { DocumentNode } from "graphql";

import { Category } from "@/utils/types/enum";

import {
  type InitialProductList,
  type ListFilters,
  buildListFilters,
  sameFilters
} from "./filters";
import { DEFAULT_SORT, type SortOption, sortFields, sortOrder } from "./sort";

export const PAGE_SIZE = 48;

const CATEGORY_PAGE_SIZES: ReadonlyMap<string, number> = new Map();

export const listPageSize = (category?: string | null) =>
  CATEGORY_PAGE_SIZES.get(category ?? "") ?? PAGE_SIZE;

const BROWSER_FILTER_CATEGORIES: ReadonlySet<string> = new Set();

export const serverReadsFilter = (category?: string | null) =>
  !BROWSER_FILTER_CATEGORIES.has(category ?? "");

export type RunQuery = (
  query: DocumentNode,
  variables: Record<string, unknown>
) => Promise<any>;

export type ListSplit = ListFilters;

// Shafts and sold-out products go to the tail, which keeps the stock order.
// Strapi's `startsWith` is a case-sensitive LIKE on Postgres.
const SHAFTS_OR_SOLD_OUT: ListSplit = {
  or: [
    ...["Шахта", "шахта"].map((word) => ({ name: { startsWith: word } })),
    { numberOf: { lte: 0 } },
    { numberOf: { null: true } }
  ]
};

const SOLD_OUT: ListSplit = {
  or: [{ numberOf: { lte: 0 } }, { numberOf: { null: true } }]
};

export const listSplit = (
  category?: string | null,
  sort: SortOption = DEFAULT_SORT
) => {
  if (category === Category.HOOKAH) return SHAFTS_OR_SOLD_OUT;
  return sort === DEFAULT_SORT ? undefined : SOLD_OUT;
};

const CHEAPEST_LEAD_CATEGORIES: readonly string[] = [Category.BONG];

export const leadsCheapest = (
  category?: string | null,
  sort: SortOption = DEFAULT_SORT
) =>
  sort === DEFAULT_SORT &&
  !!category &&
  CHEAPEST_LEAD_CATEGORIES.includes(category);

export const splitFilters = (filters: ListFilters, split: ListSplit) => ({
  head: { and: [filters, { not: split }] },
  tail: { and: [filters, split] }
});

export const mixesBrands = (
  category: string | null | undefined,
  sort: SortOption,
  filters: ListFilters
) =>
  category === Category.HOOKAH &&
  sort === DEFAULT_SORT &&
  sameFilters(filters, buildListFilters({ category }));

export const roundRobinByBrand = <T>(
  items: readonly T[],
  brandOf: (item: T) => string
): T[] => {
  const queues = new Map<string, T[]>();
  for (const item of items) {
    const brand = brandOf(item);
    const queue = queues.get(brand);
    if (queue) queue.push(item);
    else queues.set(brand, [item]);
  }
  const lists = Array.from(queues.values());
  const result: T[] = [];
  for (let round = 0; result.length < items.length; round++) {
    for (const list of lists) if (round < list.length) result.push(list[round]);
  }
  return result;
};

interface OrderEntry {
  compositeId: string;
  brand: string;
}

const listingTotal = (total: number) => {
  if (!Number.isInteger(total) || total < 0) {
    throw new Error("Strapi returned an incomplete product listing");
  }
  return total;
};

const fetchHeadOrder = async (
  run: RunQuery,
  locale: string,
  head: ListFilters,
  tail: ListFilters
) => {
  const entries: OrderEntry[] = [];
  const seen = new Set<string>();
  let tailTotal = 0;
  let headTotal = Infinity;
  while (entries.length < headTotal) {
    const { products, counted } = await run(GET_PRODUCTS_ORDER_QUERY, {
      locale,
      filters: head,
      countFilters: tail,
      start: entries.length,
      limit: PRODUCTS_ORDER_LIMIT
    });
    headTotal = listingTotal(products.meta.pagination.total);
    tailTotal = listingTotal(counted.meta.pagination.total);
    const before = entries.length;
    for (const { attributes } of products.data) {
      if (seen.has(attributes.compositeId)) continue;
      seen.add(attributes.compositeId);
      entries.push({
        compositeId: attributes.compositeId,
        brand: attributes.brand?.data?.attributes?.slug ?? ""
      });
    }
    if (entries.length === before) break;
  }
  return {
    order: roundRobinByBrand(entries, ({ brand }) => brand),
    headTotal,
    tailTotal
  };
};

interface HeadSlice {
  headProducts: unknown[];
  // Positions of the head this page covers; the tail continues after them.
  headCount: number;
  headTotal: number;
  tailTotal: number;
}

const fetchSortedHead = async (
  run: RunQuery,
  locale: string,
  head: ListFilters,
  tail: ListFilters,
  start: number,
  pageSize: number,
  sortVariables: Record<string, unknown>
): Promise<HeadSlice> => {
  const { products, counted } = await run(GET_PRODUCTS_RANGE_QUERY, {
    locale,
    filters: head,
    countFilters: tail,
    start,
    limit: pageSize,
    ...sortVariables
  });
  return {
    headProducts: products.data,
    headCount: products.data.length,
    headTotal: listingTotal(products.meta.pagination.total),
    tailTotal: listingTotal(counted.meta.pagination.total)
  };
};

type FetchTail = (slice: Omit<HeadSlice, "headProducts">) => Promise<unknown[]>;

const fetchMixedHead = async (
  run: RunQuery,
  locale: string,
  head: ListFilters,
  tail: ListFilters,
  start: number,
  pageSize: number,
  fetchTail: FetchTail
): Promise<HeadSlice & { tailProducts: unknown[] }> => {
  const { order, headTotal, tailTotal } = await fetchHeadOrder(
    run,
    locale,
    head,
    tail
  );
  if (
    start > 0 &&
    start >= order.length + tailTotal &&
    start < headTotal + tailTotal
  ) {
    throw new Error("Strapi returned an incomplete product listing");
  }
  const ids = order
    .slice(start, start + pageSize)
    .map(({ compositeId }) => compositeId);
  const slice = { headCount: ids.length, headTotal: order.length, tailTotal };
  const readCards = async () => {
    if (!ids.length) return [];
    const cards = { and: [head, { compositeId: { in: ids } }] };
    const { products } = await run(GET_PRODUCTS_RANGE_QUERY, {
      locale,
      filters: cards,
      countFilters: cards,
      start: 0,
      limit: ids.length
    });
    const byId = new Map<string, unknown>(
      products.data.map((product: any) => [
        product.attributes?.compositeId,
        product
      ])
    );
    // A card missing from a stale read leaves a gap instead of shifting later pages.
    return ids.flatMap((id) => (byId.has(id) ? [byId.get(id)] : []));
  };
  const [headProducts, tailProducts] = await Promise.all([
    readCards(),
    fetchTail(slice)
  ]);
  return { ...slice, headProducts, tailProducts };
};

interface ProductPageInput {
  run: RunQuery;
  locale: string;
  filters: ListFilters;
  pageSize: number;
  page?: number;
  query?: DocumentNode;
  split?: ListSplit;
  sort?: SortOption;
  mixBrands?: boolean;
  leadCheapest?: boolean;
}

export type ProductPage = Omit<InitialProductList, "key">;

const IN_STOCK: ListFilters = { numberOf: { gt: 0 } };

// The cheapest in-stock product opens page 1 and every later page starts one position earlier.
const fetchCheapestLed = async (
  run: RunQuery,
  locale: string,
  filters: ListFilters,
  page: number,
  pageSize: number
): Promise<ProductPage | null> => {
  const { products: cheapest, counted } = await run(GET_PRODUCTS_RANGE_QUERY, {
    locale,
    filters: { and: [filters, IN_STOCK] },
    countFilters: filters,
    start: 0,
    limit: 1,
    sort: sortFields("cheap")
  });
  const lead = cheapest.data[0];
  const leadId = lead?.attributes?.compositeId;
  if (!leadId) return null;
  const total = listingTotal(counted.meta.pagination.total);
  const pagination = {
    page,
    pageSize,
    pageCount: Math.ceil(total / pageSize),
    total
  };
  if (page > 1 && page > pagination.pageCount)
    return { products: [], pagination };
  const rest = { and: [filters, { not: { compositeId: { eq: leadId } } }] };
  const { products } = await run(GET_PRODUCTS_RANGE_QUERY, {
    locale,
    filters: rest,
    countFilters: rest,
    start: page === 1 ? 0 : (page - 1) * pageSize - 1,
    limit: page === 1 ? pageSize - 1 : pageSize
  });
  return {
    products: page === 1 ? [lead, ...products.data] : products.data,
    pagination
  };
};

export const fetchProductPage = async ({
  run,
  locale,
  filters,
  pageSize,
  page = 1,
  query = GET_PRODUCTS_QUERY,
  split,
  sort = DEFAULT_SORT,
  mixBrands = false,
  leadCheapest = false
}: ProductPageInput): Promise<ProductPage> => {
  const order = sortOrder(sort);
  const sortVariables = order ? { sort: order } : {};
  if (!split && leadCheapest && !order && query === GET_PRODUCTS_QUERY) {
    const led = await fetchCheapestLed(run, locale, filters, page, pageSize);
    if (led) return led;
  }
  if (!split) {
    const { products } = await run(query, {
      locale,
      filters,
      page,
      pageSize,
      ...sortVariables
    });
    return { products: products.data, pagination: products.meta.pagination };
  }

  const { head, tail } = splitFilters(filters, split);
  const start = (page - 1) * pageSize;
  const fetchTail: FetchTail = async ({ headCount, headTotal, tailTotal }) => {
    if (
      headCount >= pageSize ||
      tailTotal <= 0 ||
      start >= headTotal + tailTotal
    ) {
      return [];
    }
    const second = await run(GET_PRODUCTS_RANGE_QUERY, {
      locale,
      filters: tail,
      countFilters: head,
      start: Math.max(0, start - headTotal),
      limit: pageSize - headCount,
      ...sortVariables
    });
    return second.products.data;
  };
  const { headProducts, tailProducts, headTotal, tailTotal } = mixBrands
    ? await fetchMixedHead(run, locale, head, tail, start, pageSize, fetchTail)
    : await fetchSortedHead(
        run,
        locale,
        head,
        tail,
        start,
        pageSize,
        sortVariables
      ).then(async (slice) => ({
        ...slice,
        tailProducts: await fetchTail(slice)
      }));

  const total = headTotal + tailTotal;
  return {
    products: [...headProducts, ...tailProducts],
    pagination: {
      page,
      pageSize,
      pageCount: Math.ceil(total / pageSize),
      total
    }
  };
};
