"use client";

import { useSearchParams } from "next/navigation";
import { useCallback } from "react";

import { usePublicPathname } from "@/hooks/usePublicPathname";

export const usePageHref = () => {
  const pathname = usePublicPathname();
  const searchParams = useSearchParams();
  return useCallback(
    (page: number) => {
      const params = new URLSearchParams(searchParams.toString());
      params.delete("page");
      if (page > 1) params.set("page", String(page));
      const search = params.toString();
      return search ? `${pathname}?${search}` : pathname;
    },
    [pathname, searchParams]
  );
};
