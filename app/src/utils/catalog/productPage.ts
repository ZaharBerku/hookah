import { GET_PRODUCTS_QUERY, GET_PRODUCTS_RANGE_QUERY } from "@/query/schema";
import type { DocumentNode } from "graphql";

import { Category } from "@/utils/types/enum";

import type { InitialProductList, ListFilters } from "./filters";
import { DEFAULT_SORT, type SortOption, sortOrder } from "./sort";

export const PAGE_SIZE = 24;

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

export const splitFilters = (filters: ListFilters, split: ListSplit) => ({
  head: { and: [filters, { not: split }] },
  tail: { and: [filters, split] }
});

interface ProductPageInput {
  run: RunQuery;
  locale: string;
  filters: ListFilters;
  page?: number;
  query?: DocumentNode;
  split?: ListSplit;
  sort?: SortOption;
}

export type ProductPage = Omit<InitialProductList, "key">;

export const fetchProductPage = async ({
  run,
  locale,
  filters,
  page = 1,
  query = GET_PRODUCTS_QUERY,
  split,
  sort = DEFAULT_SORT
}: ProductPageInput): Promise<ProductPage> => {
  const order = sortOrder(sort);
  const sortVariables = order ? { sort: order } : {};
  if (!split) {
    const { products } = await run(query, {
      locale,
      filters,
      page,
      ...sortVariables
    });
    return { products: products.data, pagination: products.meta.pagination };
  }

  const { head, tail } = splitFilters(filters, split);
  const start = (page - 1) * PAGE_SIZE;
  const first = await run(GET_PRODUCTS_RANGE_QUERY, {
    locale,
    filters: head,
    countFilters: tail,
    start,
    limit: PAGE_SIZE,
    ...sortVariables
  });
  const headProducts: unknown[] = first.products.data;
  const headTotal: number = first.products.meta.pagination.total;
  const tailTotal: number = first.counted.meta.pagination.total;

  let tailProducts: unknown[] = [];
  if (
    headProducts.length < PAGE_SIZE &&
    tailTotal > 0 &&
    start < headTotal + tailTotal
  ) {
    const second = await run(GET_PRODUCTS_RANGE_QUERY, {
      locale,
      filters: tail,
      countFilters: head,
      start: Math.max(0, start - headTotal),
      limit: PAGE_SIZE - headProducts.length,
      ...sortVariables
    });
    tailProducts = second.products.data;
  }

  const total = headTotal + tailTotal;
  return {
    products: [...headProducts, ...tailProducts],
    pagination: {
      page,
      pageSize: PAGE_SIZE,
      pageCount: Math.ceil(total / PAGE_SIZE),
      total
    }
  };
};
