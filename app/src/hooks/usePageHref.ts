"use client";

import { useSearchParams } from "next/navigation";
import { useCallback } from "react";

import { usePublicPathname } from "@/hooks/usePublicPathname";

export const usePageHref = () => {
  const pathname = usePublicPathname();
  const searchParams = useSearchParams();
  return useCallback(
    (page: number, search: string = searchParams.toString()) => {
      const params = new URLSearchParams(search);
      params.delete("page");
      if (page > 1) params.set("page", String(page));
      const query = params.toString();
      return query ? `${pathname}?${query}` : pathname;
    },
    [pathname, searchParams]
  );
};
