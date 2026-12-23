import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { Head } from "@/componets/molecules/Head";
import { CityMenu } from "@/componets/organisms/CityMenu";
import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import { SectionText } from "@/componets/organisms/SectionText";
import { SiblingBrands } from "@/componets/organisms/SiblingBrands";
import { BrandPage } from "@/componets/pages/BrandPage";
import { GET_BRAND_BY_SLUG_QUERY } from "@/query/brand";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { getBrandTexts } from "@/lib/brandTexts";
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
import { cachedQuery } from "@/lib/server";
import { faqPlainText } from "@/utils/faqText";
import { getLocale } from "@/utils/helpers";
import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";
import { buildAlternates } from "@/utils/seo/alternates";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { productItemListJsonLd } from "@/utils/seo/itemListJsonLd";
import { SITE_NAME } from "@/utils/seo/openGraph";
import { Category } from "@/utils/types";

export const dynamic = "force-dynamic";
export const maxDuration = 45;

const breadcrumbSegments = (params: { brand: string }, name: string) => [
  { slug: "tobacco" },
  { slug: params.brand, name }
];

export default async function Brand(props: {
  params: Promise<{ locale: "uk" | "ru"; brand: string }>;
  searchParams: Promise<ListSearchParams>;
}) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const locale = getLocale(params);
  const [{ loading, data }, initialList, filter] = await Promise.all([
    cachedQuery({
      query: GET_BRAND_BY_SLUG_QUERY,
      variables: {
        slug: params.brand
      }
    }),
    getInitialProductList({
      locale: params.locale,
      searchParams,
      category: Category.TOBACCO,
      brandSlug: params.brand,
      path: `tobacco/${params.brand}`
    }),
    listingFilter({
      locale,
      category: Category.TOBACCO,
      page: "/tobacco/*",
      brandSlug: params.brand,
      searchParams
    })
  ]);

  if (!data.brands?.data?.length) notFound();

  const brandName = data.brands.data.at(0).attributes.name;
  const brandTexts = await getBrandTexts(
    locale,
    `Tobacco.Brands.${params.brand}`,
    brandName
  );
  const laterPage = isLaterListPage(searchParams);
  const [cityMenu, intro] = await Promise.all([
    listingCityMenu(locale, {
      category: Category.TOBACCO,
      brandSlug: params.brand
    }),
    laterPage
      ? undefined
      : listingIntro(brandTexts.intro, () =>
          getCategoryPriceRange(Category.TOBACCO, params.brand)
        )
  ]);
  const sections = [
    ...(brandTexts.sections ?? []),
    ...(cityMenu?.sections ?? [])
  ];
  const mainEntity = brandTexts.faq.map(
    ({ title, subtitle }: { title: string; subtitle: string }) => ({
      "@type": "Question",
      name: title,
      acceptedAnswer: {
        "@type": "Answer",
        text: faqPlainText(subtitle)
      }
    })
  );
  const faqSchema = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity
  };

  const showFaq = brandTexts.hasFaq && !laterPage;

  const breadcrumbs = await getBreadcrumbProps(
    getLocale(params),
    breadcrumbSegments(params, brandName)
  );

  return (
    <>
      <Head structuredData={showFaq ? faqSchema : undefined} />
      <Breadcrumb {...breadcrumbs} />
      <Head structuredData={productItemListJsonLd(locale, initialList)} />
      <BrandPage
        initialList={initialList}
        loading={loading}
        label={await listPageHeading(
          locale,
          searchParams,
          brandTexts.heading ?? brandName,
          breadcrumbs,
          brandTexts.paginated?.heading
        )}
        intro={intro}
        slugBrand={params.brand}
        category={Category.TOBACCO}
        defaultPageFilter="tobacco:*"
        filterMissing={filter.filterMissing}
        initialFilter={filter.initialFilter}
      />
      <SiblingBrands
        locale={locale}
        category={Category.TOBACCO}
        current={params.brand}
        total={initialList?.pagination?.total}
      />
      {!laterPage && sections.length > 0 && (
        <SectionText sections={sections} locale={locale}>
          {cityMenu && (
            <CityMenu summary={cityMenu.summary} links={cityMenu.links} />
          )}
        </SectionText>
      )}
      {showFaq && (
        <SectionFAQ
          nameTranslations={`Tobacco.Brands.${params.brand}`}
          params={params}
        />
      )}
    </>
  );
}

export async function generateMetadata(props: {
  params: Promise<{ locale: "uk" | "ru"; brand: string }>;
  searchParams: Promise<ListSearchParams>;
}) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const locale = getLocale(params);
  const { data } = await cachedQuery({
    query: GET_BRAND_BY_SLUG_QUERY,
    variables: {
      slug: params.brand
    }
  });
  if (!data.brands?.data?.length) notFound();
  const brand = data.brands.data?.at(0)?.attributes;
  const image = replaceS3WithCDN(brand.logo?.data?.attributes?.url);
  const t = await getTranslations({
    locale,
    namespace: "Tobacco.Brands"
  });
  const {
    title: brandTitle,
    description: brandDescription,
    heading,
    paginated
  } = await getBrandTexts(
    locale,
    `Tobacco.Brands.${params.brand}`,
    brand.name,
    (await getTranslations({ locale, namespace: "Breadcrumb" }))("tobacco")
  );
  const firstPage = {
    title: brandTitle,
    description: brandDescription ?? t("description", { name: brand.name })
  };
  const { title, description } = await listPageText(
    locale,
    searchParams,
    firstPage,
    breadcrumbSegments(params, brand.name),
    paginated
      ? { title: paginated.title, description: firstPage.description }
      : { heading }
  );
  return {
    title,
    description,
    robots: await getListingRobots({
      locale,
      searchParams,
      category: Category.TOBACCO,
      brandSlug: params.brand
    }),
    alternates: buildAlternates(
      locale,
      `tobacco/${params.brand}`,
      canonicalListPage(searchParams)
    ),
    openGraph: {
      title,
      description,
      siteName: SITE_NAME,
      images: [
        {
          url: image,
          type: "image/png",
          width: 200,
          height: 200,
          secureUrl: image
        }
      ],
      type: "website",
      url: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/tobacco/${params.brand}`,
      locale: locale === "uk" ? "uk_UA" : "ru_UA"
    }
  };
}
