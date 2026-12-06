"use client";

import { Tobacco } from "@/componets/templates/Tobacco";
import { FC } from "react";

import type { WeightOption } from "@/utils/catalog/tobaccoWeight";

interface TobaccoProductPagePorps {
  data: any;
  loading: boolean;
  weightOptions?: WeightOption[];
}

const TobaccoProductPage: FC<TobaccoProductPagePorps> = ({
  data,
  loading,
  weightOptions
}) => {
  if (loading) {
    return null;
  }

  return (
    <div className="w-full h-full">
      <Tobacco data={data} weightOptions={weightOptions} />
    </div>
  );
};

export { TobaccoProductPage };
