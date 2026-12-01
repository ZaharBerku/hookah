import { ProductsPage } from "@/componets/pages/ProductsPage";
import { GET_TOP_PRODUCTS_QUERY } from "@/query/schema";
import { getTranslations } from "next-intl/server";

import {
  type ListSearchParams,
  canonicalListPage,
  getInitialProductList
} from "@/lib/productList";
import { getLocale } from "@/utils/helpers";
import { buildAlternates } from "@/utils/seo/alternates";

export const dynamic = "force-dynamic";

export default async function TopProducts({
  params,
  searchParams
}: {
  params: { locale: "uk" | "ru" };
  searchParams: ListSearchParams;
}) {
  const t = await getTranslations({
    locale: getLocale(params),
    namespace: "TopProducts"
  });

  const defaultFilter = { numberOf: { gt: 0 } };
  const initialList = await getInitialProductList({
    locale: params.locale,
    searchParams,
    query: GET_TOP_PRODUCTS_QUERY,
    defaultFilter
  });

  return (
    <ProductsPage
      label={t("title")}
      quary={GET_TOP_PRODUCTS_QUERY}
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
      "top-products",
      canonicalListPage(searchParams)
    )
  };
}
