import { useSearchParams } from "next/navigation";

import { parseFilterParams } from "@/utils/catalog/filters";

function useGetAllSearchParams() {
  const searchParams = useSearchParams();

  return parseFilterParams(searchParams.entries());
}

export { useGetAllSearchParams };
