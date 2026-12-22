import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { Head } from "@/componets/molecules/Head";
import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import { BrandPage } from "@/componets/pages/BrandPage";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { brandHeadingInContext, getBrandTexts } from "@/lib/brandTexts";
import { getCategoryPriceRange } from "@/lib/categoryPrice";
import {
  isLaterListPage,
  listPageHeading,
  listPageText
} from "@/lib/listPageText";
import { listingIntro } from "@/lib/listingIntro";
import { getListingRobots } from "@/lib/listingRobots";
import { canonicalListPage, getInitialProductList } from "@/lib/productList";
import { loadSubtypeBrands } from "@/lib/subtypes";
import { hasTypeBrandDescription } from "@/utils/catalog/listingType";
import { isUnbranded } from "@/utils/catalog/unbranded";
import { checkImageFormat, getLocale } from "@/utils/helpers";
import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";
import { buildAlternates } from "@/utils/seo/alternates";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { productItemListJsonLd } from "@/utils/seo/itemListJsonLd";
import { SITE_NAME } from "@/utils/seo/openGraph";
import { Category } from "@/utils/types";

import { type SubtypePageProps, requireSubtype } from "./listing";

async function requireSubtypeBrand(
  locale: "uk" | "ru",
  type: string,
  subtype: string,
  brand: string | undefined
) {
  const gate = await requireSubtype(locale, type, subtype);
  const brandRow = (await loadSubtypeBrands(locale, type, subtype)).find(
    (row) => row?.attributes?.slug === brand
  );
  if (!brand || !brandRow) notFound();
  const name: string = isUnbranded(brand)
    ? (await getTranslations({ locale, namespace: "Unbranded" }))("name")
    : brandRow.attributes.name ?? brand;
  return { ...gate, brand, brandRow, name };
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
  const { entry, current, brand, name } = await requireSubtypeBrand(
    locale,
    type,
    subtype,
    params.brand
  );
  const namespace = `Accessory.Types.${type}.Subtypes.${subtype}.Brands.${brand}`;
  const [initialList, brandTexts] = await Promise.all([
    getInitialProductList({
      locale,
      searchParams,
      category: Category.ACCESSORY,
      type,
      subtype,
      brandSlug: brand
    }),
    getBrandTexts(locale, namespace, name)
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

  return (
    <>
      <Breadcrumb {...breadcrumbs} />
      <Head structuredData={productItemListJsonLd(locale, initialList)} />
      <BrandPage
        initialList={initialList}
        loading={false}
        label={await listPageHeading(
          locale,
          searchParams,
          brandTexts.heading ?? name,
          breadcrumbs,
          brandTexts.heading ??
            (await brandHeadingInContext(
              locale,
              brand,
              name,
              subtypeTitle(entry)
            ))
        )}
        intro={intro}
        slugBrand={brand}
        category={Category.ACCESSORY}
        type={type}
        subtype={subtype}
        defaultPageFilter="accessory:*"
      />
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
  const image = replaceS3WithCDN(
    brandRow.attributes.logo?.data?.attributes?.url
  );
  const t = await getTranslations({
    locale,
    namespace: hasTypeBrandDescription(entry)
      ? `Accessory.Types.${type}.Subtypes.${subtype}.Brands`
      : `Accessory.Types.${type}.Brands`
  });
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
  const { title, description } = await listPageText(
    locale,
    searchParams,
    {
      title: brandTitle,
      description:
        brandDescription ??
        t("description", { name, slug: brand.replace(/-/g, "_") })
    },
    breadcrumbSegments(type, current, brand, name),
    {
      heading:
        heading ??
        (await brandHeadingInContext(locale, brand, name, subtypeTitle(entry)))
    }
  );
  return {
    title,
    description,
    robots: await getListingRobots({
      locale,
      searchParams,
      category: Category.ACCESSORY,
      type,
      subtype,
      brandSlug: brand
    }),
    alternates: buildAlternates(
      locale,
      `accessory/${type}/${subtype}/${brand}`,
      canonicalListPage(searchParams)
    ),
    openGraph: {
      title,
      description,
      siteName: SITE_NAME,
      images: [
        {
          url: image,
          type: checkImageFormat(image),
          width: 200,
          height: 200,
          secureUrl: image
        }
      ],
      type: "website",
      url: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/accessory/${type}/${subtype}/${brand}`,
      locale: locale === "uk" ? "uk_UA" : "ru_UA"
    }
  };
}
