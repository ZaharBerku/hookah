import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { Head } from "@/componets/molecules/Head";
import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import { SiblingBrands } from "@/componets/organisms/SiblingBrands";
import { BrandPage } from "@/componets/pages/BrandPage";
import { GET_BRAND_BY_SLUG_QUERY } from "@/query/brand";
import { getMessages, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { getBrandTexts } from "@/lib/brandTexts";
import { getCategoryMinPrice } from "@/lib/categoryPrice";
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
import { cachedQuery } from "@/lib/server";
import { isUnbranded } from "@/utils/catalog/unbranded";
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

const TITLE_LIMIT = 65;

const brandDisplayName = async (
  locale: "uk" | "ru",
  slug: string,
  name: string
) => {
  if (!isUnbranded(slug)) return name;
  const t = await getTranslations({ locale, namespace: "Unbranded" });
  return t("name");
};

const hookahBrandKind = async (locale: "uk" | "ru", slug: string) => {
  const messages = (await getMessages({ locale })) as {
    Hookah?: { Brands?: Record<string, { kind?: unknown } | undefined> };
  };
  const kind = messages.Hookah?.Brands?.[slug]?.kind;
  return typeof kind === "string" ? kind : undefined;
};

const hookahBrandTitle = async (
  locale: "uk" | "ru",
  slug: string,
  brand: string
) => {
  const [t, kind, price] = await Promise.all([
    getTranslations({ locale, namespace: "Hookah.Metadata" }),
    hookahBrandKind(locale, slug),
    isUnbranded(slug) ? null : getCategoryMinPrice(Category.HOOKAH, slug)
  ]);
  const values = { brand, kind: kind ?? t("brandKind") };
  const shortTitle = t("brandTitle", values);
  const title =
    price === null
      ? shortTitle
      : t("brandTitleWithPrice", {
          ...values,
          price: String(Math.floor(price))
        });
  return {
    shortTitle,
    title: title.length > TITLE_LIMIT ? shortTitle : title
  };
};

const hookahBrandHeading = async (
  locale: "uk" | "ru",
  slug: string,
  brand: string
) => {
  if (isUnbranded(slug)) return brand;
  const [t, kind] = await Promise.all([
    getTranslations({ locale, namespace: "Hookah.Metadata" }),
    hookahBrandKind(locale, slug)
  ]);
  return t("brandHeading", { brand, kind: kind ?? t("brandKind") });
};

export default async function Brand(props: {
  params: Promise<{ locale: "uk" | "ru"; brand: string }>;
  searchParams: Promise<ListSearchParams>;
}) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const locale = getLocale(params);
  const [{ loading, data }, initialList] = await Promise.all([
    cachedQuery({
      query: GET_BRAND_BY_SLUG_QUERY,
      variables: {
        slug: params.brand
      }
    }),
    getInitialProductList({
      locale: params.locale,
      searchParams,
      category: Category.HOOKAH,
      brandSlug: params.brand
    })
  ]);

  if (!data.brands?.data?.length) notFound();
  const brandName = await brandDisplayName(
    locale,
    params.brand,
    data.brands.data.at(0).attributes.name
  );

  const brandTexts = await getBrandTexts(
    locale,
    `Hookah.Brands.${params.brand}`,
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

  return (
    <>
      <Head structuredData={showFaq ? faqSchema : undefined} />
      <Breadcrumb
        {...await getBreadcrumbProps(getLocale(params), [
          { slug: "hookah" },
          { slug: params.brand, name: brandName }
        ])}
      />
      <Head
        structuredData={
          isUnbranded(params.brand)
            ? undefined
            : productItemListJsonLd(locale, initialList)
        }
      />
      <BrandPage
        initialList={initialList}
        loading={loading}
        label={await listPageHeading(
          locale,
          searchParams,
          await hookahBrandHeading(locale, params.brand, brandName)
        )}
        slugBrand={params.brand}
        category={Category.HOOKAH}
        defaultPageFilter="hookah:*"
      />
      <SiblingBrands
        locale={locale}
        category={Category.HOOKAH}
        current={params.brand}
        total={initialList?.pagination?.total}
      />
      {showFaq && (
        <SectionFAQ
          nameTranslations={`Hookah.Brands.${params.brand}`}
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
    namespace: "Hookah.Brands"
  });
  const brandName = await brandDisplayName(locale, params.brand, brand.name);
  const { description: brandDescription } = await getBrandTexts(
    locale,
    `Hookah.Brands.${params.brand}`,
    brandName
  );
  const titleBrand = isUnbranded(params.brand)
    ? (await getTranslations({ locale, namespace: "Unbranded" }))("inline")
    : brandName;
  const { title, description } = await listPageText(locale, searchParams, {
    ...(await hookahBrandTitle(locale, params.brand, titleBrand)),
    description: brandDescription ?? t("description", { brand: brandName })
  });
  return {
    title,
    description,
    robots: isUnbranded(params.brand)
      ? { index: false, follow: true }
      : await getListingRobots({
          locale,
          searchParams,
          category: Category.HOOKAH,
          brandSlug: params.brand
        }),
    alternates: buildAlternates(
      locale,
      `hookah/${params.brand}`,
      canonicalListPage(searchParams)
    ),
    openGraph: {
      title,
      description,
      siteName: SITE_NAME,
      images: image
        ? [
            {
              url: image,
              type: "image/png",
              width: 200,
              height: 200,
              secureUrl: image
            }
          ]
        : [],
      type: "website",
      url: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/hookah/${params.brand}`,
      locale: locale === "uk" ? "uk_UA" : "ru_UA"
    }
  };
}
