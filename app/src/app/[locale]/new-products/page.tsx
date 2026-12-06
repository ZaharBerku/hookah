import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { ProductsPage } from "@/componets/pages/ProductsPage";
import { GET_NEW_PRODUCTS_QUERY } from "@/query/schema";
import { getTranslations } from "next-intl/server";

import { plainListMetadata } from "@/lib/listPageText";
import {
  type ListSearchParams,
  getInitialProductList
} from "@/lib/productList";
import { getLocale } from "@/utils/helpers";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";

export const dynamic = "force-dynamic";
export const maxDuration = 45;

export default async function NewProducts({
  params,
  searchParams
}: {
  params: { locale: "uk" | "ru" };
  searchParams: ListSearchParams;
}) {
  const t = await getTranslations({
    locale: getLocale(params),
    namespace: "NewProducts"
  });

  const defaultFilter = { numberOf: { gt: 0 } };
  const initialList = await getInitialProductList({
    locale: params.locale,
    searchParams,
    query: GET_NEW_PRODUCTS_QUERY,
    defaultFilter
  });

  return (
    <>
      <Breadcrumb
        {...await getBreadcrumbProps(params.locale, [
          { slug: "new-products", name: t("title") }
        ])}
      />
      <ProductsPage
        label={t("title")}
        quary={GET_NEW_PRODUCTS_QUERY}
        defaultFilter={defaultFilter}
        initialList={initialList}
        defaultPageFilter="/category"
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
  return plainListMetadata({
    locale: getLocale(params),
    searchParams,
    path: "new-products",
    namespace: "NewProducts"
  });
}
