import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { Head } from "@/componets/molecules/Head";
import { CityMenu } from "@/componets/organisms/CityMenu";
import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import { SectionText } from "@/componets/organisms/SectionText";
import { ProductsPage } from "@/componets/pages/ProductsPage";
import { GET_BRANDS_BY_TYPE_SLUG_QUERY } from "@/query/brand";
import { GET_TYPES_BY_SLUG_QUERY } from "@/query/type";
import { getTranslations } from "next-intl/server";

import { getCategoryPriceRange } from "@/lib/categoryPrice";
import { listingCityMenu } from "@/lib/landingCityLinks";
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
import { encodeFilterPage } from "@/utils/catalog/filterPageKey";
import { typeFaqTitle, typeTextSections } from "@/utils/catalog/listingType";
import { checkImageFormat, getLocale } from "@/utils/helpers";
import { buildAlternates } from "@/utils/seo/alternates";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { faqPageJsonLd } from "@/utils/seo/faqJsonLd";
import { productItemListJsonLd } from "@/utils/seo/itemListJsonLd";
import { SITE_NAME, SITE_OPEN_GRAPH_IMAGES } from "@/utils/seo/openGraph";
import { Category } from "@/utils/types";

export const dynamic = "force-dynamic";
export const maxDuration = 45;

const breadcrumbSegments = (params: { type: string }) => [
  { slug: "pod" },
  { slug: params.type }
];

export default async function PodType(props: {
  params: Promise<{ locale: "uk" | "ru"; type: string }>;
  searchParams: Promise<ListSearchParams>;
}) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const locale = getLocale(params);
  const entry = await requireListingType(locale, "Pod", params.type);
  const t = await getTranslations({
    locale,
    namespace: `Pod.Types.${params.type}`
  });

  const page = `/pod/${params.type}`;
  const laterPage = isLaterListPage(searchParams);
  const [{ data, loading }, initialList, filter, intro] = await Promise.all([
    getCachedQuery({
      params,
      query: GET_BRANDS_BY_TYPE_SLUG_QUERY,
      variables: {
        slugType: params.type,
        category: Category.POD
      }
    }),
    getInitialProductList({
      locale: params.locale,
      searchParams,
      category: Category.POD,
      type: params.type
    }),
    listingFilter({
      locale,
      category: Category.POD,
      page,
      type: params.type,
      searchParams
    }),
    laterPage
      ? undefined
      : listingIntro(entry.intro, () =>
          getCategoryPriceRange(Category.POD, undefined, params.type)
        )
  ]);
  const brands = data.brands.data;
  const cityMenu = await listingCityMenu(locale, {
    category: Category.POD,
    type: params.type
  });
  const sections = [
    ...(typeTextSections(entry) ?? []),
    ...(cityMenu?.sections ?? [])
  ];

  const breadcrumbs = await getBreadcrumbProps(
    locale,
    breadcrumbSegments(params)
  );

  return (
    <>
      <Head
        structuredData={
          laterPage ? undefined : faqPageJsonLd(t.raw("faq")) ?? undefined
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
        list={brands.length ? brands : null}
        category={Category.POD}
        type={params.type}
        sibling={params.type}
        defaultPageFilter={encodeFilterPage(page)}
        filterMissing={filter.filterMissing}
        initialFilter={filter.initialFilter}
      />
      <Head structuredData={productItemListJsonLd(locale, initialList)} />
      {laterPage ? null : (
        <SectionText sections={sections} locale={locale}>
          {cityMenu && (
            <CityMenu summary={cityMenu.summary} links={cityMenu.links} />
          )}
        </SectionText>
      )}
      {laterPage ? null : (
        <SectionFAQ
          nameTranslations={`Pod.Types.${params.type}`}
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
  await requireListingType(locale, "Pod", params.type);
  const t = await getTranslations({
    locale,
    namespace: `Pod.Types.${params.type}.Metadata`
  });
  const { data } = await cachedQuery({
    query: GET_TYPES_BY_SLUG_QUERY,
    variables: {
      slug: params.type
    }
  });
  const image =
    data.types?.data?.at(0)?.attributes?.logo?.data?.attributes?.url;
  const { title, description } = await listPageText(
    locale,
    searchParams,
    {
      title: t("title"),
      description: t("description")
    },
    breadcrumbSegments(params),
    {
      heading: (
        await getTranslations({
          locale,
          namespace: `Pod.Types.${params.type}`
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
      category: Category.POD,
      type: params.type
    }),
    alternates: buildAlternates(
      locale,
      `pod/${params.type}`,
      canonicalListPage(searchParams)
    ),
    openGraph: {
      title,
      description,
      siteName: SITE_NAME,
      type: "website",
      images: image
        ? [
            {
              url: image,
              type: checkImageFormat(image),
              width: 200,
              height: 200,
              secureUrl: image
            }
          ]
        : SITE_OPEN_GRAPH_IMAGES,
      url: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/pod/${params.type}`,
      locale: locale === "uk" ? "uk_UA" : "ru_UA"
    }
  };
}
