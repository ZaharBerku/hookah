import { Head } from "@/componets/molecules/Head";
import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import { BrandPage } from "@/componets/pages/BrandPage";
import { GET_BRAND_BY_SLUG_QUERY } from "@/query/brand";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { getBrandTexts } from "@/lib/brandTexts";
import { listPageText } from "@/lib/listPageText";
import {
  type ListSearchParams,
  canonicalListPage,
  getInitialProductList
} from "@/lib/productList";
import { cachedQuery, getCachedQuery } from "@/lib/server";
import { faqPlainText } from "@/utils/faqText";
import { getLocale } from "@/utils/helpers";
import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";
import { buildAlternates } from "@/utils/seo/alternates";
import { Category } from "@/utils/types";

export const dynamic = "force-dynamic";

export default async function Brand({
  params,
  searchParams
}: {
  params: { locale: "uk" | "ru"; brand: string };
  searchParams: ListSearchParams;
}) {
  const locale = getLocale(params);
  const tBreadcrumb = await getTranslations({
    locale,
    namespace: "Breadcrumb"
  });
  const [{ loading, data }, initialList] = await Promise.all([
    getCachedQuery({
      params,
      query: GET_BRAND_BY_SLUG_QUERY,
      variables: {
        slug: params.brand
      }
    }),
    getInitialProductList({
      locale: params.locale,
      searchParams,
      category: Category.TOBACCO,
      brandSlug: params.brand
    })
  ]);

  if (!data.brands?.data?.length) notFound();

  const brandName = data.brands.data.at(0).attributes.name;
  const slugBrand = data.brands.data.at(0).attributes.slug;
  const brandTexts = await getBrandTexts(
    locale,
    `Tobacco.Brands.${params.brand}`,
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

  const breadcrumbsJsonLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      {
        "@type": "ListItem",
        position: 1,
        name: "Головна",
        item: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}`
      },
      {
        "@type": "ListItem",
        position: 2,
        name: tBreadcrumb("tobacco"),
        item: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/tobacco`
      },
      {
        "@type": "ListItem",
        position: 3,
        name: brandName,
        item: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/tobacco/${slugBrand}`
      }
    ]
  };

  return (
    <>
      <Head
        structuredData={brandTexts.hasFaq ? faqSchema : undefined}
        breadcrumbsJsonLd={breadcrumbsJsonLd}
      />
      <BrandPage
        initialList={initialList}
        loading={loading}
        label={data.brands.data.at(0).attributes.name}
        slugBrand={params.brand}
        category={Category.TOBACCO}
        defaultPageFilter="/tobacco/*"
      />
      {brandTexts.hasFaq && (
        <SectionFAQ
          nameTranslations={`Tobacco.Brands.${params.brand}`}
          params={params}
        />
      )}
    </>
  );
}

export async function generateMetadata({
  params,
  searchParams
}: {
  params: { locale: "uk" | "ru"; brand: string };
  searchParams: ListSearchParams;
}) {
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
  const { title: brandTitle } = await getBrandTexts(
    locale,
    `Tobacco.Brands.${params.brand}`,
    brand.name
  );
  const { title, description } = await listPageText(locale, searchParams, {
    title: brandTitle,
    description: t("description", { name: brand.name })
  });
  return {
    title,
    description,
    alternates: buildAlternates(
      locale,
      `tobacco/${params.brand}`,
      canonicalListPage(searchParams)
    ),
    openGraph: {
      title,
      description,
      siteName: brandTitle,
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
