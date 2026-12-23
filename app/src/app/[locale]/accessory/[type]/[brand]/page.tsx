import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { Head } from "@/componets/molecules/Head";
import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import { SiblingBrands } from "@/componets/organisms/SiblingBrands";
import { BrandPage } from "@/componets/pages/BrandPage";
import { GET_BRAND_BY_SLUG_QUERY } from "@/query/brand";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { brandListingDescription } from "@/lib/brandListingDescription";
import { brandListingHeading } from "@/lib/brandListingHeading";
import { brandListingMetadata } from "@/lib/brandListingMetadata";
import { brandSubtypeHome } from "@/lib/brandSubtypeHome";
import { brandHeadingInContext, getBrandTexts } from "@/lib/brandTexts";
import { getCategoryPriceRange } from "@/lib/categoryPrice";
import {
  isLaterListPage,
  listPageHeading,
  listPageText
} from "@/lib/listPageText";
import { listingFilter } from "@/lib/listingFilter";
import { listingIntro } from "@/lib/listingIntro";
import { getListingSnapshot } from "@/lib/listingRobots";
import {
  type ListSearchParams,
  canonicalListPage,
  getInitialProductList
} from "@/lib/productList";
import { listingTypeTitle, requireListingType } from "@/lib/requireListingType";
import { cachedQuery } from "@/lib/server";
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
) => [
  { slug: "accessory" },
  { slug: params.type },
  { slug: params.brand, name }
];

const brandDisplayName = async (
  locale: "uk" | "ru",
  slug: string,
  name?: string
) => {
  if (!isUnbranded(slug)) return name ?? slug;
  const t = await getTranslations({ locale, namespace: "Unbranded" });
  return t("name");
};

export default async function Brand(props: {
  params: Promise<{ locale: "uk" | "ru"; brand: string; type: string }>;
  searchParams: Promise<ListSearchParams>;
}) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const locale = getLocale(params);
  await requireListingType(locale, "Accessory", params.type);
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
      category: Category.ACCESSORY,
      type: params.type,
      brandSlug: params.brand,
      path: `accessory/${params.type}/${params.brand}`
    }),
    listingFilter({
      locale,
      category: Category.ACCESSORY,
      page: "/accessory/*",
      type: params.type,
      brandSlug: params.brand,
      searchParams
    })
  ]);

  if (!data.brands?.data?.length) notFound();
  const brandName = await brandDisplayName(
    locale,
    params.brand,
    data.brands.data.at(0)?.attributes?.name
  );
  const brandTexts = await getBrandTexts(
    locale,
    `Accessory.Types.${params.type}.Brands.${params.brand}`,
    brandName
  );

  const intro = isLaterListPage(searchParams)
    ? undefined
    : await listingIntro(brandTexts.intro, () =>
        getCategoryPriceRange(Category.ACCESSORY, params.brand, params.type)
      );

  const breadcrumbs = await getBreadcrumbProps(
    getLocale(params),
    breadcrumbSegments(params, data.brands.data.at(0).attributes.name)
  );

  const label = await brandListingHeading({
    locale,
    category: "accessory",
    type: params.type,
    slug: params.brand,
    name: brandName,
    written: brandTexts.heading
  });

  return (
    <>
      <Breadcrumb {...breadcrumbs} />
      <Head structuredData={productItemListJsonLd(locale, initialList)} />
      <BrandPage
        initialList={initialList}
        loading={loading}
        label={await listPageHeading(locale, searchParams, label, breadcrumbs)}
        intro={intro}
        slugBrand={params.brand}
        category={Category.ACCESSORY}
        type={params.type}
        defaultPageFilter="accessory:*"
        filterMissing={filter.filterMissing}
        initialFilter={filter.initialFilter}
      />
      <SiblingBrands
        locale={locale}
        category={Category.ACCESSORY}
        type={params.type}
        current={params.brand}
        total={initialList?.pagination?.total}
      />
      {brandTexts.hasFaq && !isLaterListPage(searchParams) && (
        <SectionFAQ
          nameTranslations={`Accessory.Types.${params.type}.Brands.${params.brand}`}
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
  await requireListingType(locale, "Accessory", params.type);
  const { data } = await cachedQuery({
    query: GET_BRAND_BY_SLUG_QUERY,
    variables: {
      slug: params.brand,
      slugType: params.type
    }
  });
  if (!data.brands?.data?.length) notFound();
  const brand = data?.brands?.data?.at(0)?.attributes;
  const brandName = await brandDisplayName(locale, params.brand, brand?.name);
  const typeTitle = await listingTypeTitle(locale, "Accessory", params.type);
  const {
    title: brandTitle,
    description: brandDescription,
    heading
  } = await getBrandTexts(
    locale,
    `Accessory.Types.${params.type}.Brands.${params.brand}`,
    isUnbranded(params.brand)
      ? (await getTranslations({ locale, namespace: "Unbranded" }))("inline")
      : brandName,
    typeTitle
  );
  const page = canonicalListPage(searchParams);
  const { list, robots } = await getListingSnapshot({
    locale,
    searchParams,
    category: Category.ACCESSORY,
    type: params.type,
    brandSlug: params.brand
  });
  const description = await brandListingDescription({
    type: params.type,
    slug: params.brand,
    name: brandName,
    locale,
    category: "accessory",
    heading: await brandListingHeading({
      locale,
      category: "accessory",
      type: params.type,
      slug: params.brand,
      name: brandName,
      written: heading
    }),
    page,
    list,
    written: brandDescription
  });
  const { title } = await listPageText(
    locale,
    searchParams,
    { title: brandTitle, description },
    breadcrumbSegments(params, brand?.name ?? params.brand),
    {
      heading:
        heading ??
        (await brandHeadingInContext(
          locale,
          params.brand,
          brandName,
          typeTitle
        ))
    }
  );
  const subtype = await brandSubtypeHome(locale, params.type, params.brand);
  const canonicalPath = subtype
    ? `accessory/${params.type}/${subtype}/${params.brand}`
    : `accessory/${params.type}/${params.brand}`;
  const images = brandImages(brand?.logo?.data?.attributes?.url, list);
  return {
    robots,
    alternates: buildAlternates(locale, canonicalPath, page),
    ...brandListingMetadata({
      title,
      description,
      images,
      url: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/${canonicalPath}`,
      locale
    })
  };
}
