import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { Head } from "@/componets/molecules/Head";
import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import { SiblingBrands } from "@/componets/organisms/SiblingBrands";
import { BrandPage } from "@/componets/pages/BrandPage";
import { GET_BRAND_BY_SLUG_QUERY } from "@/query/brand";
import { getMessages, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { getBrandTexts } from "@/lib/brandTexts";
import {
  getCategoryMinPrice,
  getCategoryPriceRange
} from "@/lib/categoryPrice";
import {
  isLaterListPage,
  listPageHeading,
  listPageText
} from "@/lib/listPageText";
import { listingIntro } from "@/lib/listingIntro";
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

const breadcrumbSegments = (params: { brand: string }, name: string) => [
  { slug: "hookah" },
  { slug: params.brand, name }
];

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

type HookahBrandEntry = { kind?: string; alias?: string; intro?: unknown };

const hookahBrandEntry = async (
  locale: "uk" | "ru",
  slug: string
): Promise<HookahBrandEntry> => {
  const messages = (await getMessages({ locale })) as {
    Hookah?: { Brands?: Record<string, Record<string, unknown> | undefined> };
  };
  const entry = messages.Hookah?.Brands?.[slug];
  const text = (key: string) =>
    typeof entry?.[key] === "string" ? (entry[key] as string) : undefined;
  return { kind: text("kind"), alias: text("alias"), intro: entry?.intro };
};

// Brands that sell shafts name them in the title, so shafts count toward the price.
const hookahBrandPriceScope = (entry: HookahBrandEntry) => ({
  withShafts: entry.kind !== undefined
});

const hookahBrandTitle = async (
  locale: "uk" | "ru",
  slug: string,
  brand: string
) => {
  const [t, entry] = await Promise.all([
    getTranslations({ locale, namespace: "Hookah.Metadata" }),
    hookahBrandEntry(locale, slug)
  ]);
  const price = isUnbranded(slug)
    ? null
    : await getCategoryMinPrice(
        Category.HOOKAH,
        slug,
        undefined,
        hookahBrandPriceScope(entry)
      );
  const kind = entry.kind ?? t("brandKind");
  const values = entry.alias
    ? { brand, alias: entry.alias, kind: kind.toLocaleLowerCase(locale) }
    : { brand, kind };
  const named = entry.alias ? "Named" : "";
  const shortTitle = t(`brandTitle${named}`, values);
  const title =
    price === null
      ? shortTitle
      : t(`brandTitle${named}WithPrice`, {
          ...values,
          price: String(Math.floor(price))
        });
  return {
    title: title.length > TITLE_LIMIT ? shortTitle : title
  };
};

const hookahBrandHeading = async (
  locale: "uk" | "ru",
  slug: string,
  brand: string,
  entry: HookahBrandEntry
) => {
  if (isUnbranded(slug)) return brand;
  const t = await getTranslations({ locale, namespace: "Hookah.Metadata" });
  return t("brandHeading", {
    brand: entry.alias ? `${brand} (${entry.alias})` : brand,
    kind: entry.kind ?? t("brandKind")
  });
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

  const laterPage = isLaterListPage(searchParams);
  const showFaq = brandTexts.hasFaq && !laterPage;
  const entry = await hookahBrandEntry(locale, params.brand);
  const intro =
    laterPage || isUnbranded(params.brand)
      ? undefined
      : await listingIntro(entry.intro, () =>
          getCategoryPriceRange(
            Category.HOOKAH,
            params.brand,
            undefined,
            hookahBrandPriceScope(entry)
          )
        );

  const breadcrumbs = await getBreadcrumbProps(
    getLocale(params),
    breadcrumbSegments(params, brandName)
  );

  return (
    <>
      <Head structuredData={showFaq ? faqSchema : undefined} />
      <Breadcrumb {...breadcrumbs} />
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
          await hookahBrandHeading(locale, params.brand, brandName, entry),
          breadcrumbs
        )}
        intro={intro}
        slugBrand={params.brand}
        category={Category.HOOKAH}
        sibling={params.brand}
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
  const { title, description } = await listPageText(
    locale,
    searchParams,
    {
      ...(await hookahBrandTitle(locale, params.brand, titleBrand)),
      description: brandDescription ?? t("description", { brand: brandName })
    },
    breadcrumbSegments(params, brandName),
    {
      heading: await hookahBrandHeading(
        locale,
        params.brand,
        brandName,
        await hookahBrandEntry(locale, params.brand)
      )
    }
  );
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
