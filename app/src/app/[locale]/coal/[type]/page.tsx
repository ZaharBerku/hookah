import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { Head } from "@/componets/molecules/Head";
import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import { SectionText } from "@/componets/organisms/SectionText";
import { ProductsPage } from "@/componets/pages/ProductsPage";
import { GET_BRANDS_BY_TYPE_SLUG_QUERY } from "@/query/brand";
import { GET_TYPES_BY_SLUG_QUERY } from "@/query/type";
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
import { getListingRobots } from "@/lib/listingRobots";
import {
  type ListSearchParams,
  canonicalListPage,
  getInitialProductList
} from "@/lib/productList";
import { requireListingType } from "@/lib/requireListingType";
import { cachedQuery, getCachedQuery } from "@/lib/server";
import { listingTypeSections } from "@/lib/typeTextSections";
import { hasTypePriceTitle, typeFaqTitle } from "@/utils/catalog/listingType";
import { faqPlainText } from "@/utils/faqText";
import { checkImageFormat, getLocale } from "@/utils/helpers";
import { buildAlternates } from "@/utils/seo/alternates";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { productItemListJsonLd } from "@/utils/seo/itemListJsonLd";
import { SITE_NAME } from "@/utils/seo/openGraph";
import { Category } from "@/utils/types";

export const dynamic = "force-dynamic";
export const maxDuration = 45;

const breadcrumbSegments = (params: { type: string }) => [
  { slug: "coal" },
  { slug: params.type }
];

export default async function CoalType(props: {
  params: Promise<{ locale: "uk" | "ru"; type: string }>;
  searchParams: Promise<ListSearchParams>;
}) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const locale = getLocale(params);
  const entry = await requireListingType(locale, "Coal", params.type);
  const t = await getTranslations({
    locale,
    namespace: `Coal.Types.${params.type}`
  });

  const [{ data, loading }, initialList, sections, filter] = await Promise.all([
    getCachedQuery({
      params,
      query: GET_BRANDS_BY_TYPE_SLUG_QUERY,
      variables: {
        slugType: params.type,
        category: Category.COAL
      }
    }),
    getInitialProductList({
      locale: params.locale,
      searchParams,
      category: Category.COAL,
      type: params.type,
      path: `coal/${params.type}`
    }),
    listingTypeSections(entry, Category.COAL, params.type),
    listingFilter({
      locale,
      category: Category.COAL,
      page: "/coal/*",
      type: params.type,
      searchParams
    })
  ]);

  const mainEntity = t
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

  const laterPage = isLaterListPage(searchParams);
  const intro = laterPage
    ? undefined
    : await listingIntro(entry.intro, () =>
        getCategoryPriceRange(Category.COAL, undefined, params.type)
      );

  const breadcrumbs = await getBreadcrumbProps(
    getLocale(params),
    breadcrumbSegments(params)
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
        category={Category.COAL}
        type={params.type}
        sibling={params.type}
        defaultPageFilter="coal:*"
        filterMissing={filter.filterMissing}
        initialFilter={filter.initialFilter}
      />
      <Head structuredData={productItemListJsonLd(locale, initialList)} />
      {laterPage ? null : <SectionText sections={sections} locale={locale} />}
      {laterPage ? null : (
        <SectionFAQ
          nameTranslations={`Coal.Types.${params.type}`}
          title={typeFaqTitle(entry)}
          params={params}
        />
      )}
    </>
  );
}

export async function generateMetadata(props: {
  params: Promise<{ locale: "uk" | "ru"; type: string }>;
  searchParams: Promise<ListSearchParams>;
}) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const locale = getLocale(params);
  const entry = await requireListingType(locale, "Coal", params.type);
  const t = await getTranslations({
    locale,
    namespace: `Coal.Types.${params.type}.Metadata`
  });
  const [{ data }, text] = await Promise.all([
    cachedQuery({
      query: GET_TYPES_BY_SLUG_QUERY,
      variables: {
        slug: params.type
      }
    }),
    hasTypePriceTitle(entry)
      ? categoryMetadataText(Category.COAL, t, { type: params.type })
      : { title: t("title"), description: t("description") }
  ]);
  const image =
    data.types?.data?.at(0)?.attributes?.logo?.data?.attributes?.url;
  const { title, description } = await listPageText(
    locale,
    searchParams,
    text,
    breadcrumbSegments(params),
    {
      heading: (
        await getTranslations({
          locale,
          namespace: `Coal.Types.${params.type}`
        })
      )("title")
    }
  );
  return {
    title,
    description,
    robots: await getListingRobots({
      locale,
      searchParams,
      category: Category.COAL,
      type: params.type
    }),
    alternates: buildAlternates(
      locale,
      `coal/${params.type}`,
      canonicalListPage(searchParams)
    ),
    openGraph: {
      title,
      description,
      siteName: SITE_NAME,
      type: "website",
      images: [
        {
          url: image,
          type: checkImageFormat(image),
          width: 200,
          height: 200,
          secureUrl: image
        }
      ],
      url: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/coal/${params.type}`,
      locale: locale === "uk" ? "uk_UA" : "ru_UA"
    }
  };
}
