import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { Head } from "@/componets/molecules/Head";
import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import {
  SectionText,
  type TextSection
} from "@/componets/organisms/SectionText";
import { ProductsPage } from "@/componets/pages/ProductsPage";
import { getTranslations } from "next-intl/server";

import { bongHubTypes } from "@/lib/bongNav";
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
import { getListingRobots } from "@/lib/listingRobots";
import { listingShortcuts } from "@/lib/listingShortcuts";
import {
  type ListSearchParams,
  canonicalListPage,
  getInitialProductList
} from "@/lib/productList";
import { getLocale } from "@/utils/helpers";
import { buildAlternates } from "@/utils/seo/alternates";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { faqPageJsonLd } from "@/utils/seo/faqJsonLd";
import { productItemListJsonLd } from "@/utils/seo/itemListJsonLd";
import { SITE_NAME, SITE_OPEN_GRAPH_IMAGES } from "@/utils/seo/openGraph";
import { Category } from "@/utils/types";

export const dynamic = "force-dynamic";
export const maxDuration = 45;

const breadcrumbSegments = [{ slug: "bong" }];

export default async function Bong(props: {
  params: Promise<{ locale: "uk" | "ru" }>;
  searchParams: Promise<ListSearchParams>;
}) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const locale = getLocale(params);
  const t = await getTranslations({ locale, namespace: "Bong" });

  const laterPage = isLaterListPage(searchParams);
  const [{ data, loading }, initialList, filter, intro] = await Promise.all([
    getPopulatedCategoryTypes(locale, Category.BONG),
    getInitialProductList({
      locale: params.locale,
      searchParams,
      category: Category.BONG
    }),
    listingFilter({
      locale,
      category: Category.BONG,
      page: "/bong",
      searchParams
    }),
    laterPage
      ? undefined
      : listingIntro(t.raw("Main.intro"), () =>
          getCategoryPriceRange(Category.BONG)
        )
  ]);

  const types = bongHubTypes(data.types.data);

  const breadcrumbs = await getBreadcrumbProps(locale, breadcrumbSegments);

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
          locale,
          searchParams,
          t("title"),
          breadcrumbs
        )}
        intro={intro}
        list={types.length ? types : null}
        category={Category.BONG}
        filterMissing={filter.filterMissing}
        initialFilter={filter.initialFilter}
      />
      <Head structuredData={productItemListJsonLd(locale, initialList)} />
      {await listingShortcuts({
        locale,
        category: Category.BONG,
        searchParams,
        initialList,
        types
      })}
      {laterPage ? null : (
        <SectionText
          sections={t.raw("Main.sections") as TextSection[]}
          locale={locale}
        />
      )}
      {laterPage ? null : (
        <SectionFAQ nameTranslations={"Bong.Main"} params={params} />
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
  const locale = getLocale(params);
  const t = await getTranslations({ locale, namespace: "Bong.Metadata" });
  const { title, description } = await listPageText(
    locale,
    searchParams,
    await categoryMetadataText(Category.BONG, t),
    breadcrumbSegments,
    {
      heading: (await getTranslations({ locale, namespace: "Bong" }))("title")
    }
  );
  return {
    title,
    description,
    robots: await getListingRobots({
      locale,
      searchParams,
      category: Category.BONG
    }),
    alternates: buildAlternates(
      locale,
      `bong`,
      canonicalListPage(searchParams)
    ),
    openGraph: {
      title,
      description,
      siteName: SITE_NAME,
      images: SITE_OPEN_GRAPH_IMAGES,
      type: "website",
      url: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/bong`,
      locale: locale === "uk" ? "uk_UA" : "ru_UA"
    }
  };
}
