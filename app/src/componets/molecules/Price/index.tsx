import clsx from "clsx";
import { FC, type ReactNode } from "react";

import { calculeteAmountWithDiscount } from "@/utils/helpers";

interface PriceProps {
  price: number;
  discount: number;
  className?: string;
  children?: ReactNode;
}

const Price: FC<PriceProps> = ({ price, discount, className, children }) => {
  const priceWithDiscount = calculeteAmountWithDiscount(price, discount);

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 md:gap-x-4">
      <span className="inline-flex items-baseline gap-1.5 whitespace-nowrap">
        <span className={clsx("text-base-xl select-none", className)}>
          ₴{priceWithDiscount}
        </span>
        {children}
      </span>
      {Boolean(discount) && (
        <>
          <span className="select-none text-lg text-secondary-base line-through">
            ₴{price}
          </span>
          <span className="select-none text-[8px] md:text-xs text-accent-content rounded-3xl py-1.5 px-2.5 md:px-3.5 bg-secondary-content">
            -{discount}%
          </span>
        </>
      )}
    </div>
  );
};

export { Price };
