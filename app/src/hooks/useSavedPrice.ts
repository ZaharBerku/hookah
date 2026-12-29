"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useRef } from "react";

import { forgetPrice, readSavedPrice, savePrice } from "@/lib/savedPrice";
import {
  type ListFilters,
  hasListingQuery,
  parseFilterParams
} from "@/utils/catalog/filters";
import { usePathname } from "@/utils/navigation";

const PHONE_QUERY = "(max-width: 767px)";

interface SavedPriceOptions {
  /** Off where the page itself fixes the price. */
  enabled: boolean;
  /** The filter form is already on the page and refetches the list when the address changes. */
  filterReady: boolean;
  fetchFilterProduct: (values: ListFilters) => unknown;
}

/**
 * On phones, brings the price filter back when the shopper reopens a listing in the same tab. The
 * price is kept up to date on every screen, so a phone turned on its side changes nothing.
 */
export const useSavedPrice = ({
  enabled,
  filterReady,
  fetchFilterProduct
}: SavedPriceOptions) => {
  const path = usePathname();
  const search = useSearchParams().toString();
  const last = useRef<{ path: string; priced: boolean } | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const params = new URLSearchParams(search);
    const priced = parseFilterParams(params).price !== undefined;
    const opened = last.current?.path !== path;
    // A saved price is forgotten only when the shopper had it here and took it away.
    const cleared = !opened && last.current?.priced && !priced;
    last.current = { path, priced };
    if (priced) return savePrice(path, params);
    if (cleared) return forgetPrice(path);
    if (!opened || !window.matchMedia(PHONE_QUERY).matches) return;
    const saved = readSavedPrice(path);
    if (!saved || hasListingQuery(params)) return;

    // Next.js starts to follow history changes only after the first effects of a full page load.
    const listing = window.location.pathname;
    const timer = setTimeout(() => {
      const current = new URLSearchParams(window.location.search);
      if (window.location.pathname !== listing || hasListingQuery(current)) {
        return;
      }
      const price = new URLSearchParams(saved);
      price.forEach((value, name) => current.set(name, value));
      window.history.replaceState(
        null,
        "",
        `${listing}?${current}${window.location.hash}`
      );
      if (!filterReady) fetchFilterProduct(parseFilterParams(price));
    });
    return () => clearTimeout(timer);
  }, [path, search]);
};
