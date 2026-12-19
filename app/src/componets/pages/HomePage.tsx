"use client";

import { CategoryTiles } from "@/componets/molecules/CategoryTiles";
import { TrustPoints } from "@/componets/molecules/TrustPoints";
import { ProductSliderSection } from "@/componets/organisms";
import { useTranslations } from "next-intl";
import { FC } from "react";

import MainSlider from "../organisms/MainSlider";

interface HomePagePorps {
  loading?: boolean;
  data?: any;
}

const HomePage: FC<HomePagePorps> = ({ data }) => {
  const { discountProducts, newProducts, topProducts } = data;
  const t = useTranslations("Home.Main.Sections");
  return (
    <div className="flex flex-col gap-12 relative">
      <MainSlider />

      <CategoryTiles className="-mt-6 md:-mt-4" />

      <TrustPoints className="-mt-6 md:-mt-4" />

      <ProductSliderSection
        name={t("Top.name")}
        content={t("Top.content")}
        data={topProducts.data}
        href="/top-products"
        priority
      />

      <ProductSliderSection
        name={t("New.name")}
        content={t("New.content")}
        data={newProducts.data}
        href="/new-products"
      />

      <ProductSliderSection
        name={t("Discount.name")}
        content={t("Discount.content")}
        data={discountProducts.data}
        href="/discount-products"
      />
    </div>
  );
};

export { HomePage };
