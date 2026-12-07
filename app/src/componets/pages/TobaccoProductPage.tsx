"use client";

import { Tobacco } from "@/componets/templates/Tobacco";
import { FC, ReactNode } from "react";

import type { WeightOption } from "@/utils/catalog/tobaccoWeight";

interface TobaccoProductPagePorps {
  compatibleParts?: ReactNode;
  data: any;
  loading: boolean;
  weightOptions?: WeightOption[];
}

const TobaccoProductPage: FC<TobaccoProductPagePorps> = ({
  compatibleParts,
  data,
  loading,
  weightOptions
}) => {
  if (loading) {
    return null;
  }

  return (
    <div className="w-full h-full">
      <Tobacco
        compatibleParts={compatibleParts}
        data={data}
        weightOptions={weightOptions}
      />
    </div>
  );
};

export { TobaccoProductPage };
