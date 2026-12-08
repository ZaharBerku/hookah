import {
  GET_LANDING_FILL_QUERY,
  GET_LANDING_PICKS_QUERY,
  GET_LANDING_SELECTION_QUERY
} from "@/query/landingSelection";

import { LISTS_PAGE_TAG, markCatalogDegraded } from "@/lib/catalogRead";
import { isRenderable } from "@/lib/productList";
import { describeRejection, isRejectedQuery } from "@/lib/rejectedQuery";
import { cachedQuery } from "@/lib/server";
import {
  type CatalogLanding,
  landingPath,
  landingSelectionFilters
} from "@/utils/catalog/catalogLandings";
import {
  MIN_SELECTION_SIZE,
  orderSelection
} from "@/utils/catalog/landingSelections";
import { getLocale } from "@/utils/helpers";

const selectionRead = (
  locale: "uk" | "ru",
  filters: NonNullable<ReturnType<typeof landingSelectionFilters>>
) => {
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

export async function getLandingSelection(
  locale: "uk" | "ru",
  landing: CatalogLanding
): Promise<unknown[]> {
  const filters = landingSelectionFilters(landing);
  if (!filters || (!filters.picked && !filters.fill)) return [];
  let data: any;
  try {
    ({ data } = await cachedQuery({
      ...selectionRead(getLocale({ locale }), filters),
      pageTags: [LISTS_PAGE_TAG]
    }));
  } catch (error) {
    if (!isRejectedQuery(error)) throw error;
    console.warn(
      `Strapi rejected the selection of ${landingPath(landing)} (${describeRejection(error)}); listing it as empty`
    );
    data = {};
  }
  const products = orderSelection(
    filters.ids,
    data?.picked?.data?.filter(isRenderable),
    data?.fill?.data?.filter(isRenderable)
  );
  if (!products.length) markCatalogDegraded();
  else if (products.length < MIN_SELECTION_SIZE) {
    console.warn(
      `The selection of ${landingPath(landing)} in ${locale} has ${products.length} products`
    );
  }
  return products;
}
