"use client";

import { Accessory } from "@/componets/templates/Accessory";
import { FC } from "react";

interface AccessoryProductPagePorps {
  data: any;
  loading: boolean;
}

const AccessoryProductPage: FC<AccessoryProductPagePorps> = ({
  data,
  loading
}) => {
  if (loading) {
    return null;
  }

  return (
    <div className="w-full h-full">
      <Accessory data={data} />
    </div>
  );
};

export { AccessoryProductPage };
