"use client";

import { Icon, Portal } from "@/componets/atoms";
import { ListViewButton } from "@/componets/molecules/ListViewSheet";
import { PriceFilterChip } from "@/componets/molecules/PriceFilterChip";
import { SortSheetButton } from "@/componets/molecules/SortControl";
import clsx from "clsx";
import { useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import { FC, useState, useEffect, useRef } from "react";

import type { InitialFilter } from "@/utils/catalog/filterBrands";
import type { FilterScope } from "@/utils/catalog/filterFacets";
import { appliedFilterCount } from "@/utils/catalog/filters";

import { Filter } from "../Filter";

interface StickyFilterBarProps {
  fetchFilterProduct: any;
  defaultPageFilter?: string;
  sortable?: boolean;
  scope?: FilterScope;
  filterMissing?: boolean;
  initialFilter?: InitialFilter | null;
}

const StickyFilterBar: FC<StickyFilterBarProps> = ({
  fetchFilterProduct,
  defaultPageFilter,
  sortable,
  scope,
  filterMissing: knownMissing,
  initialFilter
}) => {
  const t = useTranslations("Filter");
  const [open, setOpen] = useState(false);
  const [isSticky, setIsSticky] = useState(false);
  const [filterMissing, setFilterMissing] = useState(Boolean(knownMissing));
  const sentinelRef = useRef<HTMLDivElement>(null);
  const appliedCount = appliedFilterCount(useSearchParams().entries());

  const handleOpen = () => {
    setOpen(true);
  };

  const handleClose = () => {
    setOpen(false);
  };

  const handleMissingChange = (missing: boolean) => {
    setFilterMissing(missing);
    if (missing) setOpen(false);
  };

  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => {
        setIsSticky(entry.intersectionRatio === 0);
      },
      { threshold: [0, 1], rootMargin: "-81px 0px 0px 0px" }
    );

    if (sentinelRef.current) {
      observer.observe(sentinelRef.current);
    }

    return () => {
      if (sentinelRef.current) {
        observer.unobserve(sentinelRef.current);
      }
    };
  }, []);

  return (
    <>
      <div suppressHydrationWarning ref={sentinelRef} className="h-px"></div>
      <div
        suppressHydrationWarning
        className={
          "sticky top-[81px] z-40 transition-colors duration-300 block md:hidden"
        }
      >
        <div
          className={clsx(
            "w-full py-3 relative flex justify-between gap-1 xxs:gap-2 text-xs xxs:text-sm xs:text-base after:block after:absolute after:left-full  after:w-4 after:bottom-0 after:top-0 before:block before:absolute before:right-full before:w-4 before:bottom-0 before:top-0",
            isSticky
              ? "bg-white after:bg-white before:bg-white shadow-lg shadow-card-shadow-color"
              : "bg-transparent after:bg-transparent before:bg-transparent"
          )}
        >
          {filterMissing ? (
            <span />
          ) : (
            <button
              type="button"
              aria-haspopup="dialog"
              aria-expanded={open}
              className="px-2 xxs:px-3 py-1 gap-1 items-center rounded-full flex bg-light"
              onClick={handleOpen}
            >
              {t("title")} <Icon type="SettingIcon" className="w-4 h-4" />
              {appliedCount > 0 && (
                <span className="min-w-5 h-5 px-1 rounded-full bg-primary text-black text-xs font-semibold flex items-center justify-center">
                  {appliedCount}
                </span>
              )}
            </button>
          )}
          <div className="flex gap-1 xxs:gap-2">
            {sortable && (
              <SortSheetButton fetchFilterProduct={fetchFilterProduct} />
            )}
            <ListViewButton />
          </div>
        </div>
      </div>
      {scope?.landing?.field !== "price" && (
        <PriceFilterChip
          filterReady={Boolean(initialFilter)}
          fetchFilterProduct={fetchFilterProduct}
        />
      )}
      {!knownMissing && (
        <Portal>
          <Filter
            fetchFilterProduct={fetchFilterProduct}
            defaultPageFilter={defaultPageFilter}
            initialFilter={initialFilter}
            scope={scope}
            className={clsx(
              "!fixed !inset-x-0 !bottom-0 !top-auto z-[1000] !h-[90dvh] rounded-b-none transition-transform duration-300 motion-reduce:transition-none",
              open ? "translate-y-0" : "translate-y-full"
            )}
            onClose={handleClose}
            onMissingChange={handleMissingChange}
            isMobile={true}
            open={open}
          />
        </Portal>
      )}
    </>
  );
};

export { StickyFilterBar };
