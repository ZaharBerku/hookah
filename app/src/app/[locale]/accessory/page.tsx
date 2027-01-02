import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { Head } from "@/componets/molecules/Head";
import { SectionArticles } from "@/componets/organisms/SectionArticles";
import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import {
  SectionText,
  type TextSection
} from "@/componets/organisms/SectionText";
import { ProductsPage } from "@/componets/pages/ProductsPage";
import { getTranslations } from "next-intl/server";

import {
  categoryMetadataText,
  getCategoryPriceRange
} from "@/lib/categoryPrice";
import { getPopulatedCategoryTypes } from "@/lib/categoryTypes";
import {
  isLaterListPage,
  listPageHeading,
  listPageText
} from "@/lib/listPageText";
import { listingFilter } from "@/lib/listingFilter";
import { listingIntro } from "@/lib/listingIntro";
import { listingShortcuts } from "@/lib/listingShortcuts";
import {
  type ListSearchParams,
  canonicalListPage,
  getInitialProductList
} from "@/lib/productList";
import { getLocale } from "@/utils/helpers";
import { locales } from "@/utils/navigation";
import { buildAlternates } from "@/utils/seo/alternates";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { faqPageJsonLd } from "@/utils/seo/faqJsonLd";
import { productItemListJsonLd } from "@/utils/seo/itemListJsonLd";
import { SITE_NAME, SITE_OPEN_GRAPH_IMAGES } from "@/utils/seo/openGraph";
import { Category } from "@/utils/types";

export const dynamic = "force-dynamic";
export const maxDuration = 45;

const breadcrumbSegments = [{ slug: "accessory" }];

export default async function Accessory(props: {
  params: Promise<{ locale: "uk" | "ru" }>;
  searchParams: Promise<ListSearchParams>;
}) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const t = await getTranslations({
    locale: getLocale(params),
    namespace: "Accessory"
  });

  const [{ data, loading }, initialList, filter] = await Promise.all([
    getPopulatedCategoryTypes(getLocale(params), Category.ACCESSORY),
    getInitialProductList({
      locale: params.locale,
      searchParams,
      category: Category.ACCESSORY,
      path: "accessory"
    }),
    listingFilter({
      locale: getLocale(params),
      category: Category.ACCESSORY,
      page: "/accessory",
      searchParams
    })
  ]);

  const laterPage = isLaterListPage(searchParams);
  const intro =
    laterPage || !t.has("Main.intro")
      ? undefined
      : await listingIntro(t.raw("Main.intro"), () =>
          getCategoryPriceRange(Category.ACCESSORY)
        );

  const breadcrumbs = await getBreadcrumbProps(
    getLocale(params),
    breadcrumbSegments
  );

  return (
    <>
      <Head
        structuredData={
          laterPage ? undefined : faqPageJsonLd(t.raw("Main.faq")) ?? undefined
        }
      />
      <Breadcrumb {...breadcrumbs} />
      <ProductsPage
        initialList={initialList}
        loading={loading}
        label={await listPageHeading(
          getLocale(params),
          searchParams,
          t("title"),
          breadcrumbs
        )}
        intro={intro}
        list={data.types.data}
        category={Category.ACCESSORY}
        filterMissing={filter.filterMissing}
        initialFilter={filter.initialFilter}
      />
      <Head
        structuredData={productItemListJsonLd(getLocale(params), initialList)}
      />
      {await listingShortcuts({
        locale: getLocale(params),
        category: Category.ACCESSORY,
        searchParams,
        initialList,
        types: data.types.data
      })}
      <SectionArticles
        locale={getLocale(params)}
        category={Category.ACCESSORY}
      />
      {laterPage ? null : (
        <SectionText
          sections={t.raw("Main.sections") as TextSection[]}
          locale={getLocale(params)}
        />
      )}
      {laterPage ? null : (
        <SectionFAQ nameTranslations={"Accessory.Main"} params={params} />
      )}
    </>
  );
}

export async function generateMetadata(props: {
  params: Promise<{ locale: "uk" | "ru" }>;
  searchParams: Promise<ListSearchParams>;
}) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const locale = locales.includes(params.locale) ? params.locale : "uk";
  const t = await getTranslations({ locale, namespace: "Accessory.Metadata" });
  const { title, description } = await listPageText(
    locale,
    searchParams,
    await categoryMetadataText(Category.ACCESSORY, t),
    breadcrumbSegments,
    {
      heading: (await getTranslations({ locale, namespace: "Accessory" }))(
        "title"
      )
    }
  );
  return {
    title,
    description,
    alternates: buildAlternates(
      locale,
      `accessory`,
      canonicalListPage(searchParams)
    ),
    openGraph: {
      title,
      description,
      siteName: SITE_NAME,
      images: SITE_OPEN_GRAPH_IMAGES,
      type: "website",
      url: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/accessory`,
      locale: locale === "uk" ? "uk_UA" : "ru_UA"
    }
  };
}
