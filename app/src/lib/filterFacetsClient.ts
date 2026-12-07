import type { FacetRequest } from "@/lib/filterFacets";
import type { FacetResult } from "@/utils/catalog/filterFacets";

const MAX_ENTRIES = 50;
export const FACETS_TTL_MS = 5 * 60 * 1000;

interface Entry {
  promise: Promise<FacetResult | null>;
  expiresAt: number;
}

const requests = new Map<string, Entry>();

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
  const now = Date.now();
  const cached = requests.get(body);
  requests.delete(body);
  if (cached && cached.expiresAt > now) {
    requests.set(body, cached);
    return cached.promise;
  }
  const entry: Entry = { promise: load(body), expiresAt: now + FACETS_TTL_MS };
  entry.promise.then((result) => {
    if (!result && requests.get(body) === entry) requests.delete(body);
  });
  requests.set(body, entry);
  if (requests.size > MAX_ENTRIES) {
    requests.delete(requests.keys().next().value as string);
  }
  return entry.promise;
};
