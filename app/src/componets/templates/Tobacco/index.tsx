"use client";

import {
  ProductOverviewWithGallerySection,
  WrapperProduct
} from "@/componets/organisms";
import { FC } from "react";

import type { WeightOption } from "@/utils/catalog/tobaccoWeight";

interface TobaccoProps {
  data: any;
  loading?: boolean;
  weightOptions?: WeightOption[];
}

const Tobacco: FC<TobaccoProps> = ({ data, weightOptions }) => {
  return (
    <WrapperProduct data={data}>
      <ProductOverviewWithGallerySection
        data={data}
        weightOptions={weightOptions}
      />
    </WrapperProduct>
  );
};

export { Tobacco };
