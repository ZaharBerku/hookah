"use client";

import { useTranslations } from "next-intl";

import { useURLParams } from "@/hooks/useURLParams";
import {
  PRICE_BETWEEN,
  PRICE_FROM,
  parseFilterParams,
  priceRangeValue
} from "@/utils/catalog/filters";

const PriceFilterChip = () => {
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

  return (
    <div className="pb-3 md:hidden">
      <button
        type="button"
        aria-label={`${label}. ${t("reset")}`}
        onClick={() =>
          updateURLParamsMany({
            [PRICE_BETWEEN]: undefined,
            [PRICE_FROM]: undefined
          })
        }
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
