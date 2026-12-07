import type { FacetRequest } from "@/lib/filterFacets";
import type { FacetResult } from "@/utils/catalog/filterFacets";

const MAX_ENTRIES = 50;
const requests = new Map<string, Promise<FacetResult | null>>();

const isFacetResult = (value: unknown): value is FacetResult =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as FacetResult).total === "number" &&
  typeof (value as FacetResult).counts === "object" &&
  (value as FacetResult).counts !== null;

const load = async (body: string): Promise<FacetResult | null> => {
  try {
    const response = await fetch("/api/filter-facets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body
    });
    if (!response.ok) return null;
    const { facets } = await response.json();
    return isFacetResult(facets) ? facets : null;
  } catch {
    return null;
  }
};

export const fetchFilterFacets = (
  request: FacetRequest
): Promise<FacetResult | null> => {
  const body = JSON.stringify(request);
  const pending = requests.get(body);
  if (pending) {
    requests.delete(body);
    requests.set(body, pending);
    return pending;
  }
  const promise = load(body).then((result) => {
    if (!result && requests.get(body) === promise) requests.delete(body);
    return result;
  });
  requests.set(body, promise);
  if (requests.size > MAX_ENTRIES) {
    requests.delete(requests.keys().next().value as string);
  }
  return promise;
};
