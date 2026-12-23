import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { Head } from "@/componets/molecules/Head";
import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import { BrandPage } from "@/componets/pages/BrandPage";
import { GET_BRAND_BY_SLUG_QUERY } from "@/query/brand";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { brandListingDescription } from "@/lib/brandListingDescription";
import { brandListingHeading } from "@/lib/brandListingHeading";
import { brandListingMetadata } from "@/lib/brandListingMetadata";
import { getBrandTexts } from "@/lib/brandTexts";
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
import { requireListingType } from "@/lib/requireListingType";
import { cachedQuery } from "@/lib/server";
import { encodeFilterPage } from "@/utils/catalog/filterPageKey";
import { isUnbranded } from "@/utils/catalog/unbranded";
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
) => [{ slug: "bong" }, { slug: params.type }, { slug: params.brand, name }];

const bongBrandTexts = async (
  locale: "uk" | "ru",
  type: string,
  brand: string,
  brandName: string
) => {
  const [texts, t, unbranded] = await Promise.all([
    getBrandTexts(locale, `Bong.Types.${type}.Brands.${brand}`, brandName),
    getTranslations({ locale, namespace: `Bong.Types.${type}.Brands` }),
    getTranslations({ locale, namespace: "Unbranded" })
  ]);
  const name = isUnbranded(brand) ? unbranded("inline") : brandName;
  if (texts.hasFaq) return { ...texts, name, heading: name };
  return {
    ...texts,
    name,
    title: t("Metadata.title", { name }),
    heading: t("title", { name })
  };
};

export default async function Brand(props: {
  params: Promise<{ locale: "uk" | "ru"; brand: string; type: string }>;
  searchParams: Promise<ListSearchParams>;
}) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const locale = getLocale(params);
  await requireListingType(locale, "Bong", params.type);
  const page = `/bong/${params.type}`;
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
      category: Category.BONG,
      type: params.type,
      brandSlug: params.brand,
      path: `bong/${params.type}/${params.brand}`
    }),
    listingFilter({
      locale,
      category: Category.BONG,
      page,
      type: params.type,
      brandSlug: params.brand,
      searchParams
    })
  ]);

  if (!data.brands?.data?.length) notFound();
  const brandTexts = await bongBrandTexts(
    locale,
    params.type,
    params.brand,
    data.brands.data.at(0)?.attributes?.name ?? params.brand
  );

  const breadcrumbs = await getBreadcrumbProps(
    locale,
    breadcrumbSegments(params, data.brands.data.at(0).attributes.name)
  );

  const label = await brandListingHeading({
    locale,
    category: "bong",
    type: params.type,
    slug: params.brand,
    name: brandTexts.name
  });

  return (
    <>
      <Breadcrumb {...breadcrumbs} />
      <Head structuredData={productItemListJsonLd(locale, initialList)} />
      <BrandPage
        initialList={initialList}
        loading={loading}
        label={await listPageHeading(locale, searchParams, label, breadcrumbs)}
        slugBrand={params.brand}
        category={Category.BONG}
        type={params.type}
        defaultPageFilter={encodeFilterPage(page)}
        filterMissing={filter.filterMissing}
        initialFilter={filter.initialFilter}
      />
      {brandTexts.hasFaq && !isLaterListPage(searchParams) && (
        <SectionFAQ
          nameTranslations={`Bong.Types.${params.type}.Brands.${params.brand}`}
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
  await requireListingType(locale, "Bong", params.type);
  const { data } = await cachedQuery({
    query: GET_BRAND_BY_SLUG_QUERY,
    variables: {
      slug: params.brand,
      slugType: params.type
    }
  });
  if (!data.brands?.data?.length) notFound();
  const brand = data?.brands?.data?.at(0)?.attributes;
  const {
    title: brandTitle,
    name,
    heading
  } = await bongBrandTexts(
    locale,
    params.type,
    params.brand,
    brand?.name ?? params.brand
  );
  const page = canonicalListPage(searchParams);
  const { list, robots } = await getListingSnapshot({
    locale,
    searchParams,
    category: Category.BONG,
    type: params.type,
    brandSlug: params.brand
  });
  const description = await brandListingDescription({
    name,
    type: params.type,
    locale,
    category: "bong",
    heading: await brandListingHeading({
      locale,
      category: "bong",
      type: params.type,
      slug: params.brand,
      name
    }),
    page,
    list
  });
  const { title } = await listPageText(
    locale,
    searchParams,
    { title: brandTitle, description },
    breadcrumbSegments(params, brand?.name ?? params.brand),
    { heading }
  );
  const images = brandImages(brand?.logo?.data?.attributes?.url, list);
  return {
    robots,
    alternates: buildAlternates(
      locale,
      `bong/${params.type}/${params.brand}`,
      page
    ),
    ...brandListingMetadata({
      title,
      description,
      images,
      url: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/bong/${params.type}/${params.brand}`,
      locale
    })
  };
}
