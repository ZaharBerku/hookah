"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useCallback } from "react";

export const usePageHref = () => {
  const pathname = usePathname();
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
