"use client";

import { useCallback, useEffect, useRef } from "react";

import { parseFilterParams, parseListPage } from "@/utils/catalog/filters";
import {
  saveProductListCache,
  getProductListCache,
  clearProductListCache,
  consumeScrollTarget
} from "@/utils/helpers";
import { usePathname } from "@/utils/navigation";

interface UseProductListCacheOptions {
  setProducts: (products: any[]) => void;
  setPaginationMeta: (pagination: any) => void;
  fetchFilterProduct: (values?: any, page?: number) => Promise<void>;
  initialVariables: any;
  hasInitialList?: boolean;
}

export const useProductListCache = ({
  setProducts,
  setPaginationMeta,
  fetchFilterProduct,
  initialVariables,
  hasInitialList = false
}: UseProductListCacheOptions) => {
  const pathname = usePathname();
  const restoredRef = useRef(false);

  const getCacheKey = useCallback(() => {
    const search = typeof window !== "undefined" ? window.location.search : "";
    return `${pathname}${search}`;
  }, [pathname]);

  const updateCache = useCallback(
    (products: any[], pagination: any, key = getCacheKey()) => {
      if (products && pagination) {
        saveProductListCache(key, { products, pagination });
      }
    },
    [getCacheKey]
  );

  const invalidateCache = useCallback(() => {
    clearProductListCache(getCacheKey());
  }, [getCacheKey]);

  useEffect(() => {
    const cacheKey = getCacheKey();
    const cached = getProductListCache(cacheKey);

    if (cached) {
      restoredRef.current = true;
      setProducts(cached.products);
      setPaginationMeta(cached.pagination);

      requestAnimationFrame(() => {
        const scrollTarget = consumeScrollTarget();
        if (scrollTarget) {
          const el = document.querySelector(
            `[data-composite-id="${scrollTarget}"]`
          );
          if (el) {
            el.scrollIntoView({ block: "center" });
            return;
          }
        }
      });
    } else {
      restoredRef.current = false;
      if (!hasInitialList) {
        const page = parseListPage(
          new URLSearchParams(window.location.search).getAll("page")
        );
        fetchFilterProduct(initialVariables, page);
      }
      window.scrollTo(0, 0);
    }
  }, []);

  useEffect(() => {
    const listPath = window.location.pathname;
    const handlePopState = () => {
      if (window.location.pathname !== listPath) return;
      const cached = getProductListCache(getCacheKey());
      if (cached) {
        setProducts(cached.products);
        setPaginationMeta(cached.pagination);
        return;
      }
      const params = new URLSearchParams(window.location.search);
      fetchFilterProduct(
        parseFilterParams(params),
        parseListPage(params.getAll("page"))
      );
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [getCacheKey, fetchFilterProduct, setProducts, setPaginationMeta]);

  return { updateCache, invalidateCache, restoredRef, getCacheKey };
};
