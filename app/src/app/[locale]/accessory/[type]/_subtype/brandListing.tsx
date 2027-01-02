import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { Head } from "@/componets/molecules/Head";
import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import { BrandPage } from "@/componets/pages/BrandPage";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { brandListingDescription } from "@/lib/brandListingDescription";
import { brandListingHeading } from "@/lib/brandListingHeading";
import { brandListingMetadata } from "@/lib/brandListingMetadata";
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
import { listingShortcuts } from "@/lib/listingShortcuts";
import { canonicalListPage, getInitialProductList } from "@/lib/productList";
import { loadSubtypeBrands } from "@/lib/subtypes";
import { isUnbranded } from "@/utils/catalog/unbranded";
import { getLocale } from "@/utils/helpers";
import { buildAlternates } from "@/utils/seo/alternates";
import { brandImages } from "@/utils/seo/brandImages";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { productItemListJsonLd } from "@/utils/seo/itemListJsonLd";
import { Category } from "@/utils/types";

import { type SubtypePageProps, requireSubtype } from "./listing";

async function requireSubtypeBrand(
  locale: "uk" | "ru",
  type: string,
  subtype: string,
  brand: string | undefined
) {
  const gate = await requireSubtype(locale, type, subtype);
  const brands = await loadSubtypeBrands(locale, type, subtype);
  const brandRow = brands.find((row) => row?.attributes?.slug === brand);
  if (!brand || !brandRow) notFound();
  const name: string = isUnbranded(brand)
    ? (await getTranslations({ locale, namespace: "Unbranded" }))("name")
    : brandRow.attributes.name ?? brand;
  return { ...gate, brand, brandRow, name, brands };
}

const breadcrumbSegments = (
  type: string,
  current: { slug: string; name: string },
  brand: string,
  name: string
) => [{ slug: "accessory" }, { slug: type }, current, { slug: brand, name }];

const subtypeTitle = ({ title }: { title?: unknown }) =>
  typeof title === "string" ? title : undefined;

export async function subtypeBrandPage(
  subtype: string,
  props: SubtypePageProps
) {
  const params = await props.params;
  const searchParams = await props.searchParams;
  const locale = getLocale(params);
  const { type } = params;
  const { current, brand, name, brands } = await requireSubtypeBrand(
    locale,
    type,
    subtype,
    params.brand
  );
  const namespace = `Accessory.Types.${type}.Subtypes.${subtype}.Brands.${brand}`;
  const [initialList, brandTexts, filter] = await Promise.all([
    getInitialProductList({
      locale,
      searchParams,
      category: Category.ACCESSORY,
      type,
      subtype,
      brandSlug: brand,
      path: `accessory/${type}/${subtype}/${brand}`
    }),
    getBrandTexts(locale, namespace, name),
    listingFilter({
      locale,
      category: Category.ACCESSORY,
      page: "/accessory/*",
      type,
      subtype,
      brandSlug: brand,
      searchParams
    })
  ]);

  const intro = isLaterListPage(searchParams)
    ? undefined
    : await listingIntro(brandTexts.intro, () =>
        getCategoryPriceRange(Category.ACCESSORY, brand, type, { subtype })
      );

  const breadcrumbs = await getBreadcrumbProps(
    locale,
    breadcrumbSegments(type, current, brand, name)
  );

  const label = await brandListingHeading({
    locale,
    category: "accessory",
    type,
    subtype,
    slug: brand,
    name,
    written: brandTexts.heading
  });

  return (
    <>
      <Breadcrumb {...breadcrumbs} />
      <BrandPage
        initialList={initialList}
        loading={false}
        label={await listPageHeading(locale, searchParams, label, breadcrumbs)}
        intro={intro}
        slugBrand={brand}
        category={Category.ACCESSORY}
        type={type}
        subtype={subtype}
        defaultPageFilter="accessory:*"
        filterMissing={filter.filterMissing}
        initialFilter={filter.initialFilter}
      />
      <Head structuredData={productItemListJsonLd(locale, initialList)} />
      {await listingShortcuts({
        locale,
        category: Category.ACCESSORY,
        searchParams,
        initialList,
        type,
        subtype,
        currentBrand: brand,
        brands: brands.map(({ attributes }) => attributes)
      })}
      {brandTexts.hasFaq && !isLaterListPage(searchParams) && (
        <SectionFAQ nameTranslations={namespace} params={params} />
      )}
    </>
  );
}

export async function subtypeBrandMetadata(
  subtype: string,
  props: SubtypePageProps
) {
  const params = await props.params;
  const searchParams = await props.searchParams;
  const locale = getLocale(params);
  const { type } = params;
  const { entry, current, brand, brandRow, name } = await requireSubtypeBrand(
    locale,
    type,
    subtype,
    params.brand
  );
  const {
    title: brandTitle,
    description: brandDescription,
    heading
  } = await getBrandTexts(
    locale,
    `Accessory.Types.${type}.Subtypes.${subtype}.Brands.${brand}`,
    isUnbranded(brand)
      ? (await getTranslations({ locale, namespace: "Unbranded" }))("inline")
      : name,
    subtypeTitle(entry)
  );
  const page = canonicalListPage(searchParams);
  const { list, robots } = await getListingSnapshot({
    locale,
    searchParams,
    category: Category.ACCESSORY,
    type,
    subtype,
    brandSlug: brand
  });
  const description = await brandListingDescription({
    type,
    slug: brand,
    name,
    subtype,
    locale,
    category: "accessory",
    heading: await brandListingHeading({
      locale,
      category: "accessory",
      type,
      subtype,
      slug: brand,
      name,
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
    breadcrumbSegments(type, current, brand, name),
    {
      heading:
        heading ??
        (await brandHeadingInContext(locale, brand, name, subtypeTitle(entry)))
    }
  );
  const images = brandImages(
    brandRow.attributes.logo?.data?.attributes?.url,
    list
  );
  return {
    robots,
    alternates: buildAlternates(
      locale,
      `accessory/${type}/${subtype}/${brand}`,
      page
    ),
    ...brandListingMetadata({
      title,
      description,
      images,
      url: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/accessory/${type}/${subtype}/${brand}`,
      locale
    })
  };
}
