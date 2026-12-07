"use client";

import {
  ProductOverviewWithGallerySection,
  WrapperProduct
} from "@/componets/organisms";
import { GET_ACCESSORY_BY_PRODUCT_OD_ID_QUERY } from "@/query/accessory";
import { GET_BONG_BY_PRODUCT_OD_ID_QUERY } from "@/query/bongProduct";
import { FC, ReactNode } from "react";

interface AccessoryProps {
  category?: "accessory" | "bong";
  compatibleParts?: ReactNode;
  data: any;
  loading?: boolean;
}

const Accessory: FC<AccessoryProps> = ({
  category = "accessory",
  compatibleParts,
  data
}) => {
  const variantsQuery =
    category === "bong"
      ? GET_BONG_BY_PRODUCT_OD_ID_QUERY
      : GET_ACCESSORY_BY_PRODUCT_OD_ID_QUERY;

  return (
    <WrapperProduct compatibleParts={compatibleParts} data={data}>
      <ProductOverviewWithGallerySection data={data} query={variantsQuery} />
    </WrapperProduct>
  );
};

export { Accessory };
