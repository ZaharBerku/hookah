"use client";

import {
  ProductOverviewWithGallerySection,
  WrapperProduct
} from "@/componets/organisms";
import { GET_ACCESSORY_BY_PRODUCT_OD_ID_QUERY } from "@/query/accessory";
import { GET_BONG_BY_PRODUCT_OD_ID_QUERY } from "@/query/bongProduct";
import { GET_POD_BY_PRODUCT_OD_ID_QUERY } from "@/query/podProduct";
import { FC, ReactNode } from "react";

interface AccessoryProps {
  category?: "accessory" | "bong" | "pod";
  compatibleParts?: ReactNode;
  overviewNote?: ReactNode;
  data: any;
  loading?: boolean;
}

const Accessory: FC<AccessoryProps> = ({
  category = "accessory",
  compatibleParts,
  overviewNote,
  data
}) => {
  const variantsQuery = {
    accessory: GET_ACCESSORY_BY_PRODUCT_OD_ID_QUERY,
    bong: GET_BONG_BY_PRODUCT_OD_ID_QUERY,
    pod: GET_POD_BY_PRODUCT_OD_ID_QUERY
  }[category];

  return (
    <WrapperProduct compatibleParts={compatibleParts} data={data}>
      <ProductOverviewWithGallerySection
        data={data}
        query={variantsQuery}
        note={overviewNote}
      />
    </WrapperProduct>
  );
};

export { Accessory };
