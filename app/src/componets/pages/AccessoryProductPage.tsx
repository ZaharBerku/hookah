"use client";

import { Accessory } from "@/componets/templates";
import type { DocumentNode } from "graphql";
import { FC, ReactNode } from "react";

interface AccessoryProductPagePorps {
  compatibleParts?: ReactNode;
  data: any;
  loading: boolean;
  variantsQuery?: DocumentNode;
}

const AccessoryProductPage: FC<AccessoryProductPagePorps> = ({
  compatibleParts,
  data,
  loading,
  variantsQuery
}) => {
  if (loading) {
    return null;
  }

  return (
    <div className="w-full h-full">
      <Accessory
        compatibleParts={compatibleParts}
        data={data}
        variantsQuery={variantsQuery}
      />
    </div>
  );
};

export { AccessoryProductPage };
