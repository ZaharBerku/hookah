"use client";

import { SortSelect } from "@/componets/molecules/SortControl";
import { Filter, StickyFilterBar } from "@/componets/organisms";
import { FC, PropsWithChildren } from "react";

import { useSavedPrice } from "@/hooks/useSavedPrice";
import type { InitialFilter } from "@/utils/catalog/filterBrands";
import type { FilterScope } from "@/utils/catalog/filterFacets";

interface WrapperProductWithFilterProps extends PropsWithChildren {
  defaultPageFilter?: string;
  fetchFilterProduct: any;
  sortable?: boolean;
  scope?: FilterScope;
  filterMissing?: boolean;
  initialFilter?: InitialFilter | null;
}

const WrapperProductWithFilter: FC<WrapperProductWithFilterProps> = ({
  children,
  defaultPageFilter,
  fetchFilterProduct,
  sortable,
  scope,
  filterMissing,
  initialFilter
}) => {
  useSavedPrice({
    enabled: scope?.landing?.field !== "price",
    filterReady: Boolean(initialFilter),
    fetchFilterProduct
  });

  return (
    <div className="flex flex-col md:flex-row relative">
      {!filterMissing && (
        <Filter
          fetchFilterProduct={fetchFilterProduct}
          defaultPageFilter={defaultPageFilter}
          scope={scope}
          initialFilter={initialFilter}
          isDesktopFilter
        />
      )}
      <StickyFilterBar
        fetchFilterProduct={fetchFilterProduct}
        defaultPageFilter={defaultPageFilter}
        scope={scope}
        sortable={sortable}
        filterMissing={filterMissing}
        initialFilter={initialFilter}
      />
      <div className="block md:hidden w-full max-w-74"></div>
      {sortable ? (
        <div className="flex flex-col w-full min-w-0">
          <div className="hidden md:flex justify-end pb-4 pl-4">
            <SortSelect fetchFilterProduct={fetchFilterProduct} />
          </div>
          {children}
        </div>
      ) : (
        children
      )}
    </div>
  );
};

export { WrapperProductWithFilter };
