"use client";

import { SortSelect } from "@/componets/molecules/SortControl";
import { Filter, StickyFilterBar } from "@/componets/organisms";
import { FC, PropsWithChildren } from "react";

interface WrapperProductWithFilterProps extends PropsWithChildren {
  defaultPageFilter?: string;
  fetchFilterProduct: any;
  sortable?: boolean;
}

const WrapperProductWithFilter: FC<WrapperProductWithFilterProps> = ({
  children,
  defaultPageFilter,
  fetchFilterProduct,
  sortable
}) => {
  return (
    <div className="flex flex-col md:flex-row relative">
      <Filter
        fetchFilterProduct={fetchFilterProduct}
        defaultPageFilter={defaultPageFilter}
        isDesktopFilter
      />
      <StickyFilterBar
        fetchFilterProduct={fetchFilterProduct}
        defaultPageFilter={defaultPageFilter}
        sortable={sortable}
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
