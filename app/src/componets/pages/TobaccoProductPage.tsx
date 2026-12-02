"use client";

import { WrapperWithBreadcrumb } from "@/componets/organisms";
import { Tobacco } from "@/componets/templates";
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

  const defaultText: { [key: string]: string } = {
    [data?.attributes?.compositeId]: data?.attributes?.name,
    [data?.attributes?.brand?.data?.attributes?.slug]:
      data?.attributes?.brand?.data?.attributes?.name
  };
  return (
    <WrapperWithBreadcrumb
      getDefaultTextGenerator={(subpath) =>
        defaultText[subpath] ? defaultText[subpath] : subpath
      }
    >
      <div className="w-full h-full">
        <Tobacco data={data} weightOptions={weightOptions} />
      </div>
    </WrapperWithBreadcrumb>
  );
};

export { TobaccoProductPage };
