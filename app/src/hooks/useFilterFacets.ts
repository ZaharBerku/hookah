import { useEffect, useState } from "react";

import type { FacetRequest } from "@/lib/filterFacets";
import { fetchFilterFacets } from "@/lib/filterFacetsClient";
import type { FacetResult } from "@/utils/catalog/filterFacets";

export const FACETS_DEBOUNCE_MS = 250;

export const useFilterFacets = (request: FacetRequest | null) => {
  const [result, setResult] = useState<FacetResult | null>(null);
  const key = request ? JSON.stringify(request) : null;

  useEffect(() => {
    if (!key) return;
    let current = true;
    const timer = setTimeout(() => {
      fetchFilterFacets(JSON.parse(key)).then((next) => {
        if (current) setResult(next);
      });
    }, FACETS_DEBOUNCE_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [key]);

  return result;
};
