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

export default async function DiscountProducts(props: {
  params: Promise<{ locale: "uk" | "ru" }>;
  searchParams: Promise<ListSearchParams>;
}) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const t = await getTranslations({
    locale: getLocale(params),
    namespace: "DiscountProducts"
  });

  const defaultFilter = { discount: { gt: 1 }, ...PROMO_LIST_FILTER };
  const initialList = await getInitialProductList({
    locale: params.locale,
    searchParams,
    query: GET_DISCOUNT_PRODUCTS_QUERY,
    path: "discount-products",
    defaultFilter
  });

  const breadcrumbs = await getBreadcrumbProps(params.locale, [
    { slug: "discount-products", name: t("title") }
  ]);

  return (
    <>
      <Breadcrumb {...breadcrumbs} />
      <ProductsPage
        label={await listPageHeading(
          getLocale(params),
          searchParams,
          t("title"),
          breadcrumbs
        )}
        quary={GET_DISCOUNT_PRODUCTS_QUERY}
        defaultFilter={defaultFilter}
        initialList={initialList}
        defaultPageFilter="category"
      />
    </>
  );
}

export async function generateMetadata(props: {
  params: Promise<{ locale: "uk" | "ru" }>;
  searchParams: Promise<ListSearchParams>;
}) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  return plainListMetadata({
    locale: getLocale(params),
    searchParams,
    path: "discount-products",
    namespace: "DiscountProducts"
  });
}
