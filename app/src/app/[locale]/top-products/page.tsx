import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { ProductsPage } from "@/componets/pages/ProductsPage";
import { GET_TOP_PRODUCTS_QUERY } from "@/query/schema";
import { getTranslations } from "next-intl/server";

import { listPageHeading, plainListMetadata } from "@/lib/listPageText";
import {
  CLIENT_LIST_TIMEOUT_MS,
  type ListSearchParams,
  getInitialProductList
} from "@/lib/productList";
import { PROMO_LIST_FILTER, parseListPage } from "@/utils/catalog/filters";
import { getLocale } from "@/utils/helpers";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";

export const dynamic = "force-dynamic";
export const maxDuration = 45;

export default async function TopProducts(props: {
  params: Promise<{ locale: "uk" | "ru" }>;
  searchParams: Promise<ListSearchParams>;
}) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const t = await getTranslations({
    locale: getLocale(params),
    namespace: "TopProducts"
  });

  const initialList = await getInitialProductList({
    locale: params.locale,
    searchParams,
    query: GET_TOP_PRODUCTS_QUERY,
    timeoutMs:
      parseListPage(searchParams.page) > 1 ? undefined : CLIENT_LIST_TIMEOUT_MS,
    defaultFilter: PROMO_LIST_FILTER
  });

  const breadcrumbs = await getBreadcrumbProps(params.locale, [
    { slug: "top-products", name: t("title") }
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
        quary={GET_TOP_PRODUCTS_QUERY}
        defaultFilter={PROMO_LIST_FILTER}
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
