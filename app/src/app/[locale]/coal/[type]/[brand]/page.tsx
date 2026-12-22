import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { Head } from "@/componets/molecules/Head";
import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import { SiblingBrands } from "@/componets/organisms/SiblingBrands";
import { BrandPage } from "@/componets/pages/BrandPage";
import { GET_BRAND_BY_SLUG_QUERY } from "@/query/brand";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { brandHeadingInContext, getBrandTexts } from "@/lib/brandTexts";
import {
  isLaterListPage,
  listPageHeading,
  listPageText
} from "@/lib/listPageText";
import { getListingRobots } from "@/lib/listingRobots";
import {
  type ListSearchParams,
  canonicalListPage,
  getInitialProductList
} from "@/lib/productList";
import { listingTypeTitle, requireListingType } from "@/lib/requireListingType";
import { cachedQuery } from "@/lib/server";
import { faqPlainText } from "@/utils/faqText";
import { checkImageFormat, getLocale } from "@/utils/helpers";
import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";
import { buildAlternates } from "@/utils/seo/alternates";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { productItemListJsonLd } from "@/utils/seo/itemListJsonLd";
import { SITE_NAME } from "@/utils/seo/openGraph";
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

  const [{ loading, data }, initialList] = await Promise.all([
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
      brandSlug: params.brand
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
          brandName,
          breadcrumbs,
          await brandHeadingInContext(
            locale,
            params.brand,
            brandName,
            await listingTypeTitle(locale, "Coal", params.type)
          )
        )}
        slugBrand={params.brand}
        category={Category.COAL}
        type={params.type}
        defaultPageFilter="coal:*"
      />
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
  const image = replaceS3WithCDN(brand.logo?.data?.attributes?.url);
  const t = await getTranslations({
    locale,
    namespace: "Coal.Brands"
  });
  const typeTitle = await listingTypeTitle(locale, "Coal", params.type);
  const { title: brandTitle } = await getBrandTexts(
    locale,
    `Coal.Brands.${params.brand}`,
    brand.name,
    typeTitle
  );
  const { title, description } = await listPageText(
    locale,
    searchParams,
    {
      title: brandTitle,
      description: t("description", { name: brand.name })
    },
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
  return {
    title,
    description,
    robots: await getListingRobots({
      locale,
      searchParams,
      category: Category.COAL,
      type: params.type,
      brandSlug: params.brand
    }),
    alternates: buildAlternates(
      locale,
      `coal/${params.type}/${params.brand}`,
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
      url: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/coal/${params.type}/${params.brand}`,
      locale: locale === "uk" ? "uk_UA" : "ru_UA"
    }
  };
}
