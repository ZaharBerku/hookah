import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { ProductsPage } from "@/componets/pages/ProductsPage";
import { GET_DISCOUNT_PRODUCTS_QUERY } from "@/query/schema";
import { getTranslations } from "next-intl/server";

import { listPageHeading, plainListMetadata } from "@/lib/listPageText";
import {
  type ListSearchParams,
  getInitialProductList
} from "@/lib/productList";
import { PROMO_LIST_FILTER } from "@/utils/catalog/filters";
import { getLocale } from "@/utils/helpers";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";

export const dynamic = "force-dynamic";
export const maxDuration = 45;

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

  const defaultFilter = { discount: { gt: 1 }, ...PROMO_LIST_FILTER };
  const initialList = await getInitialProductList({
    locale: params.locale,
    searchParams,
    query: GET_DISCOUNT_PRODUCTS_QUERY,
    defaultFilter
  });

  return (
    <>
      <Breadcrumb
        {...await getBreadcrumbProps(params.locale, [
          { slug: "discount-products", name: t("title") }
        ])}
      />
      <ProductsPage
        label={await listPageHeading(
          getLocale(params),
          searchParams,
          t("title")
        )}
        quary={GET_DISCOUNT_PRODUCTS_QUERY}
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
  return plainListMetadata({
    locale: getLocale(params),
    searchParams,
    path: "discount-products",
    namespace: "DiscountProducts"
  });
}
