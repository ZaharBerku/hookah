import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { ProductsPage } from "@/componets/pages/ProductsPage";
import { GET_TOP_PRODUCTS_QUERY } from "@/query/schema";
import { getTranslations } from "next-intl/server";

import { plainListMetadata } from "@/lib/listPageText";
import {
  CLIENT_LIST_TIMEOUT_MS,
  type ListSearchParams,
  getInitialProductList
} from "@/lib/productList";
import { getLocale } from "@/utils/helpers";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";

export const dynamic = "force-dynamic";
export const maxDuration = 45;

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
    timeoutMs: CLIENT_LIST_TIMEOUT_MS,
    defaultFilter
  });

  return (
    <>
      <Breadcrumb
        {...await getBreadcrumbProps(params.locale, [
          { slug: "top-products", name: t("title") }
        ])}
      />
      <ProductsPage
        label={t("title")}
        quary={GET_TOP_PRODUCTS_QUERY}
        defaultFilter={defaultFilter}
        initialList={initialList}
        defaultPageFilter="category"
      />
    </>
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
    ...(await plainListMetadata({
      locale: getLocale(params),
      searchParams,
      path: "top-products",
      namespace: "TopProducts"
    })),
    robots: { index: false, follow: true }
  };
}
