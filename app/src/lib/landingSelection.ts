import {
  GET_LANDING_FILL_QUERY,
  GET_LANDING_PICKS_QUERY,
  GET_LANDING_SELECTION_QUERY
} from "@/query/landingSelection";

import {
  FIXED_LIST_PAGE_TAGS,
  addPageTags,
  listPageTags,
  markCatalogDegraded,
  memoizeInRender,
  productNumberPageTag,
  selectionPageTags,
  shownProductPageTags
} from "@/lib/catalogRead";
import {
  type ListSearchParams,
  isRenderable,
  listingReadBudget,
  ownsRoute
} from "@/lib/productList";
import { describeRejection, isRejectedQuery } from "@/lib/rejectedQuery";
import { cachedQuery } from "@/lib/server";
import { withTimeout } from "@/lib/withTimeout";
import {
  type CatalogLanding,
  LANDING_SECTIONS,
  landingPath,
  landingSelectionFilters
} from "@/utils/catalog/catalogLandings";
import {
  MIN_SELECTION_SIZE,
  type SelectionFilters,
  orderSelection
} from "@/utils/catalog/landingSelections";
import { sortFields } from "@/utils/catalog/sort";
import { getLocale } from "@/utils/helpers";

const SELECTION_TIMEOUT = "Strapi landing selection timed out";

interface SelectionResult {
  products: unknown[];
}

const EMPTY: SelectionResult = { products: [] };

const lastSelections = new Map<string, SelectionResult>();

const selectionRead = (locale: "uk" | "ru", filters: SelectionFilters) => {
  const { picked, fill, sort } = filters;
  const query =
    picked && fill
      ? GET_LANDING_SELECTION_QUERY
      : picked
        ? GET_LANDING_PICKS_QUERY
        : GET_LANDING_FILL_QUERY;
  return {
    query,
    variables: {
      locale,
      ...(picked ? { picked } : {}),
      ...(fill ? { fill, sort } : {})
    }
  };
};

// A list of picks alone changes only with them. A fill-up comes out of the section's listing, and one ordered by price follows every price there.
const pageTagsOf = ({ section, filter, selection }: CatalogLanding) => {
  if (!selection?.fill?.length) return FIXED_LIST_PAGE_TAGS;
  const route = ownsRoute({ landing: filter }) ? LANDING_SECTIONS[section] : {};
  const byPrice = sortFields(selection.fillSort ?? "popular").some((field) =>
    field.startsWith("price:")
  );
  return byPrice ? listPageTags(route) : selectionPageTags(route);
};

const timedRead = async (
  request: { query: any; variables: Record<string, unknown> },
  landing: CatalogLanding,
  searchParams: ListSearchParams
) =>
  (
    await withTimeout(
      cachedQuery({ ...request, pageTags: pageTagsOf(landing) }),
      listingReadBudget(searchParams).timeoutMs,
      SELECTION_TIMEOUT
    )
  ).data as any;

const readSelection = async (
  locale: "uk" | "ru",
  landing: CatalogLanding,
  filters: SelectionFilters,
  searchParams: ListSearchParams
) => {
  const read = (parts: SelectionFilters) =>
    timedRead(selectionRead(locale, parts), landing, searchParams);
  let rejection: unknown;
  try {
    return await read(filters);
  } catch (error) {
    if (!isRejectedQuery(error)) throw error;
    rejection = error;
  }
  if (filters.picked && filters.fill) {
    console.warn(
      `Strapi rejected the fill-up of ${landingPath(landing)} (${describeRejection(rejection)}); listing its own products only`
    );
    try {
      return await read({ ...filters, fill: null });
    } catch (error) {
      if (!isRejectedQuery(error)) throw error;
      rejection = error;
    }
  }
  console.warn(
    `Strapi rejected the selection of ${landingPath(landing)} (${describeRejection(rejection)}); listing it as empty`
  );
  return {};
};

const listedSelection = async (
  locale: "uk" | "ru",
  landing: CatalogLanding,
  filters: SelectionFilters,
  searchParams: ListSearchParams
): Promise<SelectionResult> => {
  const data = await readSelection(locale, landing, filters, searchParams);
  const products = orderSelection<any>(
    filters.ids,
    data?.picked?.data?.filter(isRenderable),
    data?.fill?.data?.filter(isRenderable)
  );
  addPageTags([
    ...filters.ids.map(productNumberPageTag),
    ...shownProductPageTags(
      products.flatMap(({ attributes }) => attributes.compositeId ?? [])
    )
  ]);
  return { products };
};

const loadSelection = async (
  locale: "uk" | "ru",
  landing: CatalogLanding,
  searchParams: ListSearchParams
): Promise<SelectionResult> => {
  const filters = landingSelectionFilters(landing);
  if (!filters || (!filters.picked && !filters.fill)) return EMPTY;
  const key = `${locale}/${landingPath(landing)}`;
  let result: SelectionResult;
  try {
    result = await listedSelection(locale, landing, filters, searchParams);
  } catch (error) {
    const timedOut =
      error instanceof Error && error.message === SELECTION_TIMEOUT;
    if (!timedOut || !listingReadBudget(searchParams).clientFallback) {
      throw error;
    }
    const last = lastSelections.get(key);
    console.warn(
      `The selection of ${key} timed out; ${last ? "showing the last one read" : "listing it as empty"}`
    );
    markCatalogDegraded();
    return last ?? EMPTY;
  }
  const { products } = result;
  if (!products.length) markCatalogDegraded();
  else {
    lastSelections.set(key, result);
    if (products.length < MIN_SELECTION_SIZE) {
      console.warn(
        `The selection of ${landingPath(landing)} in ${locale} has ${products.length} products`
      );
    }
  }
  return result;
};

const selectionOf = (
  locale: "uk" | "ru",
  landing: CatalogLanding,
  searchParams: ListSearchParams
) => {
  const current = getLocale({ locale });
  return memoizeInRender(`selection:${current}/${landingPath(landing)}`, () =>
    loadSelection(current, landing, searchParams)
  );
};

export const getLandingSelection = async (
  locale: "uk" | "ru",
  landing: CatalogLanding,
  searchParams: ListSearchParams = {}
): Promise<unknown[]> =>
  (await selectionOf(locale, landing, searchParams)).products;
