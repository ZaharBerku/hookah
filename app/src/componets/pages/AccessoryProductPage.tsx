"use client";

import { Accessory } from "@/componets/templates/Accessory";
import { FC, ReactNode } from "react";

interface AccessoryProductPagePorps {
  category?: "accessory" | "bong" | "pod";
  compatibleParts?: ReactNode;
  data: any;
  loading: boolean;
}

const AccessoryProductPage: FC<AccessoryProductPagePorps> = ({
  category,
  compatibleParts,
  data,
  loading
}) => {
  if (loading) {
    return null;
  }

  return (
    <div className="w-full h-full">
      <Accessory
        category={category}
        compatibleParts={compatibleParts}
        data={data}
      />
    </div>
  );
};

export { AccessoryProductPage };
