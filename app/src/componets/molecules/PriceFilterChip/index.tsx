"use client";

import { useTranslations } from "next-intl";
import type { FC } from "react";

import { useURLParams } from "@/hooks/useURLParams";
import {
  type ListFilters,
  PRICE_BETWEEN,
  PRICE_FROM,
  parseFilterParams,
  priceRangeValue
} from "@/utils/catalog/filters";

interface PriceFilterChipProps {
  /** The filter form is already on the page and refetches the list when the address changes. */
  filterReady: boolean;
  fetchFilterProduct: (values: ListFilters) => unknown;
}

const PriceFilterChip: FC<PriceFilterChipProps> = ({
  filterReady,
  fetchFilterProduct
}) => {
  const t = useTranslations("Filter.price");
  const { searchParams, updateURLParamsMany } = useURLParams();
  const range = priceRangeValue(
    parseFilterParams(searchParams.entries()).price as
      | { between?: unknown; gte?: unknown }
      | undefined,
    Infinity
  );
  if (!range) return null;

  const [from, to] = range;
  const values = { from: String(from), to: String(to) };
  const label =
    to === Infinity
      ? t("above", values)
      : t(from > 0 ? "between" : "below", values);

  const handleReset = () => {
    // Every price condition of the address goes, also one the filter did not write.
    const conditions = Array.from(searchParams.keys()).filter(
      (key) => key.split(".")[0] === "price"
    );
    updateURLParamsMany({
      [PRICE_BETWEEN]: undefined,
      [PRICE_FROM]: undefined,
      ...Object.fromEntries(conditions.map((key) => [key, undefined]))
    });
    if (!filterReady) {
      fetchFilterProduct(
        parseFilterParams(new URLSearchParams(window.location.search))
      );
    }
  };

  return (
    <div className="pb-3 md:hidden">
      <button
        type="button"
        aria-label={`${label}. ${t("reset")}`}
        onClick={handleReset}
        className="inline-flex min-h-11 items-center gap-2 rounded-full border border-black border-opacity-20 bg-white px-4 text-sm text-black outline-none focus-visible:ring-2 focus-visible:ring-primary-text"
      >
        {label}
        <span aria-hidden="true" className="text-lg leading-none">
          ×
        </span>
      </button>
    </div>
  );
};

export { PriceFilterChip };
