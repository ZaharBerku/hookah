import { PRODUCT_FACETS_QUERY } from "@/query/filterFacets";

import { cachedQuery } from "@/lib/server";
import { withTimeout } from "@/lib/withTimeout";
import {
  FacetCounts,
  FacetGroupInput,
  FacetResult,
  MAX_FACET_GROUPS,
  MAX_FACET_VALUES
} from "@/utils/catalog/filterFacets";
import {
  FILTER_FIELDS,
  ListFilters,
  asNumericValue,
  isNumericFilterPath
} from "@/utils/catalog/filters";

export interface FacetRequest {
  locale: "uk" | "ru";
  filters: ListFilters;
  groups: FacetGroupInput[];
}

interface FacetResponse {
  total: number;
  groups: { field: string; counts: { value: unknown; count: number }[] }[];
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  Object.prototype.toString.call(value) === "[object Object]";

const isScalar = (value: unknown) =>
  typeof value === "string" ||
  typeof value === "boolean" ||
  (typeof value === "number" && Number.isFinite(value));

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const isFilterPath = (path: unknown): path is string =>
  typeof path === "string" && FILTER_FIELDS.has(path.split(".")[0]);

export const parseFacetRequest = (body: unknown): FacetRequest | null => {
  if (!isPlainObject(body)) return null;
  const { locale, filters, groups } = body;
  if (locale !== "uk" && locale !== "ru") return null;
  if (!isPlainObject(filters) || !Object.keys(filters).every(isFilterPath)) {
    return null;
  }
  if (!Array.isArray(groups) || groups.length > MAX_FACET_GROUPS) return null;
  let valueCount = 0;
  const parsed: FacetGroupInput[] = [];
  for (const group of groups) {
    if (!isPlainObject(group) || !isFilterPath(group.field)) return null;
    const { values } = group;
    if (!Array.isArray(values) || !values.every(isScalar)) return null;
    valueCount += values.length;
    if (valueCount > MAX_FACET_VALUES) return null;
    const numeric = isNumericFilterPath(group.field);
    parsed.push({
      field: group.field,
      values: values.map((value) =>
        numeric && typeof value === "string" ? asNumericValue(value) : value
      )
    });
  }
  return { locale, filters, groups: parsed };
};

export async function loadFilterFacets(
  request: FacetRequest
): Promise<FacetResult | null> {
  const controller = new AbortController();
  try {
    const { data } = await withTimeout(
      cachedQuery({
        query: PRODUCT_FACETS_QUERY,
        variables: { ...request },
        signal: controller.signal,
        projection: true,
        storeWhen: () => "store"
      }),
      3000,
      "Filter facets timed out",
      () => controller.abort()
    );
    const { total, groups } = data.productFacets as FacetResponse;
    if (!isCount(total) || !Array.isArray(groups)) {
      throw new Error("Filter facets returned malformed totals");
    }
    const counts: FacetCounts = {};
    for (const { field, counts: values } of groups) {
      if (
        !Array.isArray(values) ||
        !values.every(({ count }) => isCount(count))
      ) {
        throw new Error("Filter facets returned malformed counts");
      }
      const byValue = (counts[field] ??= {});
      for (const { value, count } of values) byValue[String(value)] = count;
    }
    return { total, counts };
  } catch (error) {
    console.error("Filter facets could not be loaded", error);
    return null;
  }
}
