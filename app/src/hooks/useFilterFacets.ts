import { useEffect, useState } from "react";

import type { FacetRequest } from "@/lib/filterFacets";
import { fetchFilterFacets } from "@/lib/filterFacetsClient";
import type { FacetResult } from "@/utils/catalog/filterFacets";

export const FACETS_DEBOUNCE_MS = 250;

interface Answer {
  key: string;
  result: FacetResult | null;
}

export const useFilterFacets = (request: FacetRequest | null) => {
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

  return answer && answer.key === key ? answer.result : null;
};
