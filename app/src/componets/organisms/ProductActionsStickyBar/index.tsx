import { BuyButton } from "@/componets/molecules/BuyButton";
import { Liker } from "@/componets/molecules/Liker";
import { Price } from "@/componets/molecules/Price";
import { FC, useEffect } from "react";

import { effectiveDiscount } from "@/utils/helpers/calculeteAmountWithDiscount";

interface ProductActionsStickyBarProps {
  id: string;
  odId: string;
  likes: string;
  data: any;
  numberOf?: number;
}

const ProductActionsStickyBar: FC<ProductActionsStickyBarProps> = ({
  id,
  likes,
  data,
  odId
}) => {
  useEffect(() => {
    const isMobile = window.matchMedia("(max-width: 768px)").matches;
    if (isMobile) {
      document.body.style.paddingBottom = "76px";
      return () => {
        document.body.style.paddingBottom = "0px";
      };
    }
  }, []);
  return (
    <div
      data-product-actions
      className={
        "flex justify-between items-center gap-5 z-50 fixed md:hidden w-full bg-white bottom-0 left-0 p-4 shadow-2xl shadow-black"
      }
    >
      <div className="flex-1">
        <Price price={data.price} discount={effectiveDiscount(data)} />
      </div>
      <div className="flex gap-1 flex-1">
        <Liker id={id} likes={likes} odId={odId} />
        <BuyButton data={data} id={id} full={true} addSurface="product_page" />
      </div>
    </div>
  );
};

export { ProductActionsStickyBar };
