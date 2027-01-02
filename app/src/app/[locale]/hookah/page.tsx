import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { Head } from "@/componets/molecules/Head";
import { SectionArticles } from "@/componets/organisms/SectionArticles";
import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import {
  SectionText,
  type TextSection
} from "@/componets/organisms/SectionText";
import { ProductsPage } from "@/componets/pages/ProductsPage";
import { GET_ALL_BRANDS_QUERY } from "@/query/brand";
import { getTranslations } from "next-intl/server";

import {
  categoryMetadataText,
  getCategoryPriceRange
} from "@/lib/categoryPrice";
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
import { getCachedQuery } from "@/lib/server";
import { fillSectionPrices } from "@/utils/catalog/textPrices";
import { faqPlainText } from "@/utils/faqText";
import { getLocale } from "@/utils/helpers";
import { buildAlternates } from "@/utils/seo/alternates";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { productItemListJsonLd } from "@/utils/seo/itemListJsonLd";
import { SITE_NAME, SITE_OPEN_GRAPH_IMAGES } from "@/utils/seo/openGraph";
import { Category } from "@/utils/types";

export const dynamic = "force-dynamic";
export const maxDuration = 45;

const breadcrumbSegments = [{ slug: "hookah" }];

export default async function Hookah(props: {
  params: Promise<{ locale: "uk" | "ru" }>;
  searchParams: Promise<ListSearchParams>;
}) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const t = await getTranslations({
    locale: getLocale(params),
    namespace: "Hookah"
  });
  const locale = getLocale(params);
  const tFAQ = await getTranslations({ locale, namespace: "Hookah.Main" });

  const laterPage = isLaterListPage(searchParams);

  const [{ data, loading }, initialList, priceRange, filter] =
    await Promise.all([
      getCachedQuery({
        params,
        query: GET_ALL_BRANDS_QUERY,
        variables: {
          category: Category.HOOKAH
        }
      }),
      getInitialProductList({
        locale: params.locale,
        searchParams,
        category: Category.HOOKAH,
        path: "hookah"
      }),
      laterPage ? null : getCategoryPriceRange(Category.HOOKAH),
      listingFilter({
        locale,
        category: Category.HOOKAH,
        page: "/hookah",
        searchParams
      })
    ]);

  const intro =
    laterPage || !tFAQ.has("intro")
      ? undefined
      : await listingIntro(tFAQ.raw("intro"), async () => priceRange);

  const mainEntity = tFAQ
    .raw("faq")
    .map(({ title, subtitle }: { title: string; subtitle: string }) => ({
      "@type": "Question",
      name: title,
      acceptedAnswer: {
        "@type": "Answer",
        text: faqPlainText(subtitle)
      }
    }));
  const faqSchema = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity
  };

  const breadcrumbs = await getBreadcrumbProps(
    getLocale(params),
    breadcrumbSegments
  );

  return (
    <>
      <Head structuredData={laterPage ? undefined : faqSchema} />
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
        list={data.brands.data}
        category={Category.HOOKAH}
        filterMissing={filter.filterMissing}
        initialFilter={filter.initialFilter}
      />
      <Head structuredData={productItemListJsonLd(locale, initialList)} />
      {await listingShortcuts({
        locale,
        category: Category.HOOKAH,
        searchParams,
        initialList,
        brands: filter.initialFilter?.brands
      })}
      <SectionArticles locale={locale} category={Category.HOOKAH} />
      {laterPage ? null : (
        <SectionText
          sections={fillSectionPrices(
            tFAQ.raw("sections") as TextSection[],
            priceRange
          )}
          locale={locale}
        />
      )}
      {laterPage ? null : (
        <SectionFAQ nameTranslations={"Hookah.Main"} params={params} />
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
  const t = await getTranslations({ locale, namespace: "Hookah.Metadata" });
  const { title, description } = await listPageText(
    locale,
    searchParams,
    await categoryMetadataText(Category.HOOKAH, t, { withRange: true }),
    breadcrumbSegments,
    {
      heading: (await getTranslations({ locale, namespace: "Hookah" }))("title")
    }
  );
  return {
    title,
    description,
    alternates: buildAlternates(
      locale,
      `hookah`,
      canonicalListPage(searchParams)
    ),
    openGraph: {
      title,
      description,
      siteName: SITE_NAME,
      images: SITE_OPEN_GRAPH_IMAGES,
      type: "website",
      url: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/hookah`,
      locale: locale === "uk" ? "uk_UA" : "ru_UA"
    }
  };
}
