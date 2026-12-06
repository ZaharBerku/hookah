"use client";

import {
  ProductOverviewWithGallerySection,
  WrapperProduct
} from "@/componets/organisms";
import { FC, ReactNode } from "react";

import type { WeightOption } from "@/utils/catalog/tobaccoWeight";

interface TobaccoProps {
  compatibleParts?: ReactNode;
  data: any;
  loading?: boolean;
  weightOptions?: WeightOption[];
}

const Tobacco: FC<TobaccoProps> = ({
  compatibleParts,
  data,
  weightOptions
}) => {
  return (
    <WrapperProduct compatibleParts={compatibleParts} data={data}>
      <ProductOverviewWithGallerySection
        data={data}
        weightOptions={weightOptions}
      />
    </WrapperProduct>
  );
};

export { Tobacco };
