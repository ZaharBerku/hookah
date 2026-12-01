import { ProductsPage } from "@/componets/pages/ProductsPage";
import { GET_DISCOUNT_PRODUCTS_QUERY } from "@/query/schema";
import { getTranslations } from "next-intl/server";

import {
  type ListSearchParams,
  canonicalListPage,
  getInitialProductList
} from "@/lib/productList";
import { getLocale } from "@/utils/helpers";
import { buildAlternates } from "@/utils/seo/alternates";

export const dynamic = "force-dynamic";

export default async function DiscountProducts({
  params,
  searchParams
}: {
  params: { locale: "uk" | "ru" };
  searchParams: ListSearchParams;
}) {
  const t = await getTranslations({
    locale: getLocale(params),
    namespace: "DiscountProducts"
  });

  const defaultFilter = { discount: { gt: 1 }, numberOf: { gt: 0 } };
  const initialList = await getInitialProductList({
    locale: params.locale,
    searchParams,
    query: GET_DISCOUNT_PRODUCTS_QUERY,
    defaultFilter
  });

  return (
    <ProductsPage
      label={t("title")}
      quary={GET_DISCOUNT_PRODUCTS_QUERY}
      defaultFilter={defaultFilter}
      initialList={initialList}
      defaultPageFilter="/category"
    />
  );
}

export async function generateMetadata({
  params,
  searchParams
}: {
  params: { locale: "uk" | "ru" };
  searchParams: ListSearchParams;
}) {
  return {
    alternates: buildAlternates(
      getLocale(params),
      "discount-products",
      canonicalListPage(searchParams)
    )
  };
}
