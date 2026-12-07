"use client";

import { Hookah } from "@/componets/templates/Hookah";
import { FC, ReactNode } from "react";

interface HookahProductPageProps {
  compatibleParts?: ReactNode;
  data: any;
  loading: boolean;
}

const HookahProductPage: FC<HookahProductPageProps> = ({
  compatibleParts,
  data,
  loading
}) => {
  if (loading) {
    return null;
  }
  return (
    <div className="w-full h-full">
      <Hookah compatibleParts={compatibleParts} data={data} />
    </div>
  );
};

export { HookahProductPage };
