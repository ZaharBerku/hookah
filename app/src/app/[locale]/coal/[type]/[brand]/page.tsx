import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { Head } from "@/componets/molecules/Head";
import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import { SiblingBrands } from "@/componets/organisms/SiblingBrands";
import { BrandPage } from "@/componets/pages/BrandPage";
import { GET_BRAND_BY_SLUG_QUERY } from "@/query/brand";
import { notFound } from "next/navigation";

import { brandListingDescription } from "@/lib/brandListingDescription";
import { brandListingHeading } from "@/lib/brandListingHeading";
import { brandListingMetadata } from "@/lib/brandListingMetadata";
import { brandHeadingInContext, getBrandTexts } from "@/lib/brandTexts";
import {
  isLaterListPage,
  listPageHeading,
  listPageText
} from "@/lib/listPageText";
import { listingFilter } from "@/lib/listingFilter";
import { getListingSnapshot } from "@/lib/listingRobots";
import {
  type ListSearchParams,
  canonicalListPage,
  getInitialProductList
} from "@/lib/productList";
import { listingTypeTitle, requireListingType } from "@/lib/requireListingType";
import { cachedQuery } from "@/lib/server";
import { faqPlainText } from "@/utils/faqText";
import { getLocale } from "@/utils/helpers";
import { buildAlternates } from "@/utils/seo/alternates";
import { brandImages } from "@/utils/seo/brandImages";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { productItemListJsonLd } from "@/utils/seo/itemListJsonLd";
import { Category } from "@/utils/types";

export const dynamic = "force-dynamic";
export const maxDuration = 45;

const breadcrumbSegments = (
  params: { type: string; brand: string },
  name: string
) => [{ slug: "coal" }, { slug: params.type }, { slug: params.brand, name }];

export default async function Brand(props: {
  params: Promise<{ locale: "uk" | "ru"; brand: string; type: string }>;
  searchParams: Promise<ListSearchParams>;
}) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const locale = getLocale(params);
  await requireListingType(locale, "Coal", params.type);

  const [{ loading, data }, initialList, filter] = await Promise.all([
    cachedQuery({
      query: GET_BRAND_BY_SLUG_QUERY,
      variables: {
        slug: params.brand,
        slugType: params.type
      }
    }),
    getInitialProductList({
      locale: params.locale,
      searchParams,
      category: Category.COAL,
      type: params.type,
      brandSlug: params.brand,
      path: `coal/${params.type}/${params.brand}`
    }),
    listingFilter({
      locale,
      category: Category.COAL,
      page: "/coal/*",
      type: params.type,
      brandSlug: params.brand,
      searchParams
    })
  ]);

  if (!data.brands?.data?.length) notFound();

  const brandName = data.brands.data?.at(0)?.attributes?.name;
  const brandTexts = await getBrandTexts(
    locale,
    `Coal.Brands.${params.brand}`,
    brandName
  );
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

  const showFaq = brandTexts.hasFaq && !isLaterListPage(searchParams);

  const breadcrumbs = await getBreadcrumbProps(
    getLocale(params),
    breadcrumbSegments(params, brandName)
  );

  const label = await brandListingHeading({
    locale,
    category: "coal",
    type: params.type,
    slug: params.brand,
    name: brandName
  });

  return (
    <>
      <Head structuredData={showFaq ? faqSchema : undefined} />
      <Breadcrumb {...breadcrumbs} />
      <BrandPage
        initialList={initialList}
        loading={loading}
        label={await listPageHeading(locale, searchParams, label, breadcrumbs)}
        slugBrand={params.brand}
        category={Category.COAL}
        type={params.type}
        defaultPageFilter="coal:*"
        filterMissing={filter.filterMissing}
        initialFilter={filter.initialFilter}
      />
      <Head structuredData={productItemListJsonLd(locale, initialList)} />
      <SiblingBrands
        locale={locale}
        category={Category.COAL}
        type={params.type}
        current={params.brand}
        total={initialList?.pagination?.total}
      />
      {showFaq && (
        <SectionFAQ
          nameTranslations={`Coal.Brands.${params.brand}`}
          params={params}
        />
      )}
    </>
  );
}

export async function generateMetadata(props: {
  params: Promise<{ locale: "uk" | "ru"; brand: string; type: string }>;
  searchParams: Promise<ListSearchParams>;
}) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const locale = getLocale(params);
  await requireListingType(locale, "Coal", params.type);
  const { data } = await cachedQuery({
    query: GET_BRAND_BY_SLUG_QUERY,
    variables: {
      slug: params.brand,
      slugType: params.type
    }
  });
  if (!data.brands?.data?.length) notFound();
  const brand = data.brands.data?.at(0)?.attributes;
  const typeTitle = await listingTypeTitle(locale, "Coal", params.type);
  const { title: brandTitle } = await getBrandTexts(
    locale,
    `Coal.Brands.${params.brand}`,
    brand.name,
    typeTitle
  );
  const page = canonicalListPage(searchParams);
  const { list, robots } = await getListingSnapshot({
    locale,
    searchParams,
    category: Category.COAL,
    type: params.type,
    brandSlug: params.brand
  });
  const description = await brandListingDescription({
    locale,
    category: "coal",
    heading: await brandListingHeading({
      locale,
      category: "coal",
      type: params.type,
      slug: params.brand,
      name: brand.name
    }),
    page,
    list
  });
  const { title } = await listPageText(
    locale,
    searchParams,
    { title: brandTitle, description },
    breadcrumbSegments(params, brand.name),
    {
      heading: await brandHeadingInContext(
        locale,
        params.brand,
        brand.name,
        typeTitle
      )
    }
  );
  const images = brandImages(brand.logo?.data?.attributes?.url, list);
  return {
    robots,
    alternates: buildAlternates(
      locale,
      `coal/${params.type}/${params.brand}`,
      page
    ),
    ...brandListingMetadata({
      title,
      description,
      images,
      url: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/coal/${params.type}/${params.brand}`,
      locale
    })
  };
}
