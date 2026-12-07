import { useEffect, useState } from "react";

import type { FacetRequest } from "@/lib/filterFacets";
import { fetchFilterFacets } from "@/lib/filterFacetsClient";
import type { FacetResult } from "@/utils/catalog/filterFacets";

export const FACETS_DEBOUNCE_MS = 250;

interface Answer {
  key: string;
  result: FacetResult | null;
}

export interface FilterFacetsState {
  facets: FacetResult | null;
  stale: boolean;
}

const NONE: FilterFacetsState = { facets: null, stale: false };

export const useFilterFacets = (
  request: FacetRequest | null
): FilterFacetsState => {
  const [answer, setAnswer] = useState<Answer | null>(null);
  const key = request ? JSON.stringify(request) : null;

  useEffect(() => {
    if (!key) {
      setAnswer(null);
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      fetchFilterFacets(JSON.parse(key)).then((result) => {
        if (current) setAnswer({ key, result });
      });
    }, FACETS_DEBOUNCE_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [key]);

  if (!key || !answer?.result) return NONE;
  return { facets: answer.result, stale: answer.key !== key };
};
