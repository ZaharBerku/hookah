import {
  CANDIDATE_LIMIT,
  GET_LANDING_CANDIDATES_QUERY,
  GET_LANDING_FILL_QUERY,
  GET_LANDING_PICKS_QUERY,
  GET_LANDING_SELECTION_QUERY,
  landingCandidatesVariables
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
  type CandidateProduct,
  MIN_SELECTION_SIZE,
  type SelectionFilters,
  orderSelection,
  ruleSelection
} from "@/utils/catalog/landingSelections";
import { getLocale } from "@/utils/helpers";

const SELECTION_TIMEOUT = "Strapi landing selection timed out";

interface SelectionResult {
  products: unknown[];
  shafts: ReadonlySet<number>;
}

const EMPTY: SelectionResult = { products: [], shafts: new Set() };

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

const timedRead = async (
  request: { query: any; variables: Record<string, unknown> },
  searchParams: ListSearchParams
) =>
  (
    await withTimeout(
      cachedQuery({ ...request, pageTags: [LISTS_PAGE_TAG] }),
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
    timedRead(selectionRead(locale, parts), searchParams);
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
  return {
    products: orderSelection(
      filters.ids,
      data?.picked?.data?.filter(isRenderable),
      data?.fill?.data?.filter(isRenderable)
    ),
    shafts: new Set()
  };
};

const ruledSelection = async (
  locale: "uk" | "ru",
  landing: CatalogLanding,
  filters: SelectionFilters,
  searchParams: ListSearchParams
): Promise<SelectionResult> => {
  let candidates: any;
  try {
    candidates = await timedRead(
      {
        query: GET_LANDING_CANDIDATES_QUERY,
        variables: landingCandidatesVariables(filters.candidates)
      },
      searchParams
    );
  } catch (error) {
    if (!isRejectedQuery(error)) throw error;
    console.warn(
      `Strapi rejected the candidates of ${landingPath(landing)} (${describeRejection(error)}); listing it as empty`
    );
    return EMPTY;
  }
  const primary = (candidates?.primary?.data ?? []) as CandidateProduct[];
  const secondary = (candidates?.secondary?.data ?? []) as CandidateProduct[];
  if (Math.max(primary.length, secondary.length) >= CANDIDATE_LIMIT) {
    console.warn(
      `The candidates of ${landingPath(landing)} reached the read limit of ${CANDIDATE_LIMIT}; the least liked are left out`
    );
  }
  const groups = ruleSelection(
    landing.selection!.rule!,
    primary,
    secondary.map(({ attributes }) => attributes.odId)
  );
  const ids = [...groups.assembled, ...groups.shafts];
  if (!ids.length) return EMPTY;
  return {
    ...(await listedSelection(
      locale,
      landing,
      landingSelectionFilters(landing, ids)!,
      searchParams
    )),
    shafts: new Set(groups.shafts)
  };
};

const loadSelection = async (
  locale: "uk" | "ru",
  landing: CatalogLanding,
  searchParams: ListSearchParams
): Promise<SelectionResult> => {
  const filters = landingSelectionFilters(landing);
  if (!filters || (!filters.picked && !filters.fill && !filters.candidates))
    return EMPTY;
  const key = `${locale}/${landingPath(landing)}`;
  let result: SelectionResult;
  try {
    result = await (filters.candidates ? ruledSelection : listedSelection)(
      locale,
      landing,
      filters,
      searchParams
    );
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

export const getLandingSelectionGroups = async (
  locale: "uk" | "ru",
  landing: CatalogLanding,
  searchParams: ListSearchParams = {}
) => {
  const { products, shafts } = await selectionOf(locale, landing, searchParams);
  const isShaft = (product: unknown) =>
    shafts.has((product as CandidateProduct).attributes.odId);
  return {
    assembled: products.filter((product) => !isShaft(product)),
    shafts: products.filter(isShaft)
  };
};
