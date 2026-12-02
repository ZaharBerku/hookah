import {
  GET_POPULATED_TYPES_BY_CATEGORY_QUERY,
  GET_TYPES_BY_CATEGORY_QUERY
} from "@/query/type";

import { getCachedQuery } from "@/lib/server";

export async function getPopulatedCategoryTypes(
  locale: "uk" | "ru",
  category: string
) {
  const params = { locale };
  const variables = { locale, category };
  try {
    const result = await getCachedQuery({
      params,
      query: GET_POPULATED_TYPES_BY_CATEGORY_QUERY,
      variables
    });
    if (Array.isArray(result.data?.types?.data)) return result;
  } catch {
    // The original cached list is still usable if the product filter fails.
  }
  return getCachedQuery({
    params,
    query: GET_TYPES_BY_CATEGORY_QUERY,
    variables
  });
}
