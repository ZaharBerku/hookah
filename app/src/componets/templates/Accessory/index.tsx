"use client";

import {
  ProductOverviewWithGallerySection,
  WrapperProduct
} from "@/componets/organisms";
import { GET_ACCESSORY_BY_PRODUCT_OD_ID_QUERY } from "@/query/accessory";
import type { DocumentNode } from "graphql";
import { FC, ReactNode } from "react";

interface AccessoryProps {
  compatibleParts?: ReactNode;
  data: any;
  loading?: boolean;
  variantsQuery?: DocumentNode;
}

const Accessory: FC<AccessoryProps> = ({
  compatibleParts,
  data,
  variantsQuery = GET_ACCESSORY_BY_PRODUCT_OD_ID_QUERY
}) => {
  return (
    <WrapperProduct compatibleParts={compatibleParts} data={data}>
      <ProductOverviewWithGallerySection data={data} query={variantsQuery} />
    </WrapperProduct>
  );
};

export { Accessory };
