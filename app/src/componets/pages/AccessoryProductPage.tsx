"use client";

import { Accessory } from "@/componets/templates/Accessory";
import { FC, ReactNode } from "react";

interface AccessoryProductPagePorps {
  compatibleParts?: ReactNode;
  data: any;
  loading: boolean;
}

const AccessoryProductPage: FC<AccessoryProductPagePorps> = ({
  compatibleParts,
  data,
  loading
}) => {
  if (loading) {
    return null;
  }

  return (
    <div className="w-full h-full">
      <Accessory compatibleParts={compatibleParts} data={data} />
    </div>
  );
};

export { AccessoryProductPage };
