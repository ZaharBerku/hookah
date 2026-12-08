import {
  GET_LANDING_FILL_QUERY,
  GET_LANDING_PICKS_QUERY,
  GET_LANDING_SELECTION_QUERY
} from "@/query/landingSelection";

import {
  LISTS_PAGE_TAG,
  markCatalogDegraded,
  memoizeInRender
} from "@/lib/catalogRead";
import {
  type ListSearchParams,
  isRenderable,
  listingReadBudget
} from "@/lib/productList";
import { describeRejection, isRejectedQuery } from "@/lib/rejectedQuery";
import { cachedQuery } from "@/lib/server";
import { withTimeout } from "@/lib/withTimeout";
import {
  type CatalogLanding,
  landingPath,
  landingSelectionFilters
} from "@/utils/catalog/catalogLandings";
import {
  MIN_SELECTION_SIZE,
  type SelectionFilters,
  orderSelection
} from "@/utils/catalog/landingSelections";
import { getLocale } from "@/utils/helpers";

const SELECTION_TIMEOUT = "Strapi landing selection timed out";

const lastSelections = new Map<string, unknown[]>();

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

const readSelection = async (
  locale: "uk" | "ru",
  landing: CatalogLanding,
  filters: SelectionFilters,
  searchParams: ListSearchParams
) => {
  const read = async (parts: SelectionFilters) =>
    (
      await withTimeout(
        cachedQuery({
          ...selectionRead(locale, parts),
          pageTags: [LISTS_PAGE_TAG]
        }),
        listingReadBudget(searchParams).timeoutMs,
        SELECTION_TIMEOUT
      )
    ).data as any;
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

const loadSelection = async (
  locale: "uk" | "ru",
  landing: CatalogLanding,
  searchParams: ListSearchParams
): Promise<unknown[]> => {
  const filters = landingSelectionFilters(landing);
  if (!filters || (!filters.picked && !filters.fill)) return [];
  const key = `${locale}/${landingPath(landing)}`;
  let data: any;
  try {
    data = await readSelection(locale, landing, filters, searchParams);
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
    return last ?? [];
  }
  const products = orderSelection(
    filters.ids,
    data?.picked?.data?.filter(isRenderable),
    data?.fill?.data?.filter(isRenderable)
  );
  if (!products.length) markCatalogDegraded();
  else {
    lastSelections.set(key, products);
    if (products.length < MIN_SELECTION_SIZE) {
      console.warn(
        `The selection of ${landingPath(landing)} in ${locale} has ${products.length} products`
      );
    }
  }
  return products;
};

export const getLandingSelection = (
  locale: "uk" | "ru",
  landing: CatalogLanding,
  searchParams: ListSearchParams = {}
): Promise<unknown[]> => {
  const current = getLocale({ locale });
  return memoizeInRender(`selection:${current}/${landingPath(landing)}`, () =>
    loadSelection(current, landing, searchParams)
  );
};
