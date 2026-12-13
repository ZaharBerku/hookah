"use client";

import { Accessory } from "@/componets/templates/Accessory";
import { FC, ReactNode } from "react";

interface AccessoryProductPagePorps {
  category?: "accessory" | "bong" | "pod";
  compatibleParts?: ReactNode;
  overviewNote?: ReactNode;
  data: any;
  loading: boolean;
}

const AccessoryProductPage: FC<AccessoryProductPagePorps> = ({
  category,
  compatibleParts,
  overviewNote,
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
        overviewNote={overviewNote}
        data={data}
      />
    </div>
  );
};

export { AccessoryProductPage };
