"use client";

import {
  ProductOverviewWithGallerySection,
  WrapperProduct
} from "@/componets/organisms";
import { GET_ACCESSORY_BY_PRODUCT_OD_ID_QUERY } from "@/query/accessory";
import { FC, ReactNode } from "react";

interface AccessoryProps {
  compatibleParts?: ReactNode;
  data: any;
  loading?: boolean;
}

const Accessory: FC<AccessoryProps> = ({ compatibleParts, data }) => {
  return (
    <WrapperProduct compatibleParts={compatibleParts} data={data}>
      <ProductOverviewWithGallerySection
        data={data}
        query={GET_ACCESSORY_BY_PRODUCT_OD_ID_QUERY}
      />
    </WrapperProduct>
  );
};

export { Accessory };
