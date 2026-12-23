import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { Head } from "@/componets/molecules/Head";
import {
  type BrandLinkGroup,
  BrandLinks
} from "@/componets/organisms/BrandLinks";
import { CityMenu } from "@/componets/organisms/CityMenu";
import { PriceTable } from "@/componets/organisms/PriceTable";
import { SectionArticles } from "@/componets/organisms/SectionArticles";
import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import {
  SectionText,
  type TextSection
} from "@/componets/organisms/SectionText";
import { ProductsPage } from "@/componets/pages/ProductsPage";
import { GET_BRANDS_BY_TYPE_SLUG_QUERY } from "@/query/brand";
import { getTranslations } from "next-intl/server";

import {
  categoryMetadataText,
  getCategoryPriceRange
} from "@/lib/categoryPrice";
import { getPopulatedCategoryTypes } from "@/lib/categoryTypes";
import { listingCityMenu } from "@/lib/landingCityLinks";
import {
  isLaterListPage,
  listPageHeading,
  listPageText
} from "@/lib/listPageText";
import { listingFilter } from "@/lib/listingFilter";
import { listingIntro } from "@/lib/listingIntro";
import {
  type ListSearchParams,
  canonicalListPage,
  getInitialProductList
} from "@/lib/productList";
import { getCachedQuery } from "@/lib/server";
import { withReadDeadline } from "@/lib/withTimeout";
import { priceTableMonth, priceTableRows } from "@/utils/catalog/priceTable";
import { SORT_PARAM } from "@/utils/catalog/sort";
import { isUnbranded } from "@/utils/catalog/unbranded";
import { faqPlainText } from "@/utils/faqText";
import { getLocale } from "@/utils/helpers";
import { buildAlternates } from "@/utils/seo/alternates";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { productItemListJsonLd } from "@/utils/seo/itemListJsonLd";
import { SITE_NAME, SITE_OPEN_GRAPH_IMAGES } from "@/utils/seo/openGraph";
import { Category } from "@/utils/types";

export const dynamic = "force-dynamic";
export const maxDuration = 45;

const breadcrumbSegments = [{ slug: "coal" }];

const PRICE_TABLE_TIMEOUT_MS = 40_000;

type Named = { attributes: { name: string; slug?: string; slugType?: string } };

async function brandLinkGroups(
  locale: "uk" | "ru",
  types: Named[]
): Promise<BrandLinkGroup[]> {
  try {
    return await withReadDeadline(
      (signal) =>
        Promise.all(
          types.map(async ({ attributes: { name, slugType } }) => {
            const { data } = await getCachedQuery({
              params: { locale },
              query: GET_BRANDS_BY_TYPE_SLUG_QUERY,
              variables: { slugType, category: Category.COAL },
              signal
            });
            const href = `/${locale}/coal/${slugType}`;
            return {
              name,
              href,
              brands: ((data?.brands?.data ?? []) as Named[])
                .filter(({ attributes }) => !isUnbranded(attributes.slug))
                .map(({ attributes }) => ({
                  name: attributes.name,
                  href: `${href}/${attributes.slug}`
                }))
            };
          })
        ),
      5000,
      "Coal brand links timed out"
    );
  } catch {
    return [];
  }
}

export default async function Coal(props: {
  params: Promise<{ locale: "uk" | "ru" }>;
  searchParams: Promise<ListSearchParams>;
}) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const locale = getLocale(params);
  const t = await getTranslations({
    locale,
    namespace: "Coal"
  });
  const tFAQ = await getTranslations({ locale, namespace: "Coal.Main" });

  const laterPage = isLaterListPage(searchParams);

  const [{ data, loading }, initialList, popularList, cityMenu, filter] =
    await Promise.all([
      getPopulatedCategoryTypes(locale, Category.COAL),
      getInitialProductList({
        locale: params.locale,
        searchParams,
        category: Category.COAL,
        path: "coal"
      }),
      laterPage
        ? null
        : getInitialProductList({
            locale: params.locale,
            searchParams: { [SORT_PARAM]: "popular" },
            category: Category.COAL,
            timeoutMs: PRICE_TABLE_TIMEOUT_MS
          }),
      laterPage
        ? undefined
        : listingCityMenu(locale, { category: Category.COAL }),
      listingFilter({
        locale,
        category: Category.COAL,
        page: "/coal",
        searchParams
      })
    ]);
  const priceRows = priceTableRows(locale, popularList?.products);
  const intro = laterPage
    ? undefined
    : await listingIntro(tFAQ.raw("intro"), () =>
        getCategoryPriceRange(Category.COAL)
      );

  const brandGroups = await brandLinkGroups(locale, data?.types?.data ?? []);

  const mainEntity = tFAQ
    .raw("faq")
    .map(({ title, subtitle }: { title: string; subtitle: string }) => ({
      "@type": "Question",
      name: title,
      acceptedAnswer: {
        "@type": "Answer",
        text: faqPlainText(subtitle)
      }
    }));
  const faqSchema = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity
  };

  const breadcrumbs = await getBreadcrumbProps(
    getLocale(params),
    breadcrumbSegments
  );

  return (
    <>
      <Head structuredData={laterPage ? undefined : faqSchema} />
      <Breadcrumb {...breadcrumbs} />
      <Head structuredData={productItemListJsonLd(locale, initialList)} />
      <ProductsPage
        initialList={initialList}
        loading={loading}
        label={await listPageHeading(
          locale,
          searchParams,
          t("title"),
          breadcrumbs
        )}
        intro={intro}
        list={data.types.data}
        category={Category.COAL}
        filterMissing={filter.filterMissing}
        initialFilter={filter.initialFilter}
      />
      <BrandLinks title={t("brandLinks")} groups={brandGroups} />
      <SectionArticles locale={locale} category={Category.COAL} />
      {laterPage ? null : (
        <SectionText
          sections={[
            ...(tFAQ.raw("sections") as TextSection[]),
            ...(cityMenu?.sections ?? [])
          ]}
          locale={locale}
        >
          <PriceTable
            caption={tFAQ("priceTable.caption", {
              count: priceRows.length,
              month: priceTableMonth(locale)
            })}
            productLabel={tFAQ("priceTable.product")}
            priceLabel={tFAQ("priceTable.price")}
            rows={priceRows}
            formatPrice={(price) =>
              tFAQ("priceTable.priceValue", { price: String(price) })
            }
          />
          {cityMenu && (
            <CityMenu summary={cityMenu.summary} links={cityMenu.links} />
          )}
        </SectionText>
      )}
      {laterPage ? null : (
        <SectionFAQ nameTranslations={"Coal.Main"} params={params} />
      )}
    </>
  );
}

export async function generateMetadata(props: {
  params: Promise<{ locale: "uk" | "ru" }>;
  searchParams: Promise<ListSearchParams>;
}) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const locale = getLocale(params);
  const t = await getTranslations({ locale, namespace: "Coal.Metadata" });
  const { title, description } = await listPageText(
    locale,
    searchParams,
    await categoryMetadataText(Category.COAL, t),
    breadcrumbSegments,
    {
      heading: (await getTranslations({ locale, namespace: "Coal" }))("title")
    }
  );
  return {
    title,
    description,
    alternates: buildAlternates(
      locale,
      `coal`,
      canonicalListPage(searchParams)
    ),
    openGraph: {
      title,
      description,
      siteName: SITE_NAME,
      images: SITE_OPEN_GRAPH_IMAGES,
      type: "website",
      url: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/coal`,
      locale: locale === "uk" ? "uk_UA" : "ru_UA"
    }
  };
}
