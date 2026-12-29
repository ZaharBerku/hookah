import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { Head } from "@/componets/molecules/Head";
import { CityMenu } from "@/componets/organisms/CityMenu";
import { PriceTable } from "@/componets/organisms/PriceTable";
import { SectionArticles } from "@/componets/organisms/SectionArticles";
import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import { SectionText } from "@/componets/organisms/SectionText";
import { ProductsPage } from "@/componets/pages/ProductsPage";
import { GET_BRANDS_BY_TYPE_SLUG_QUERY } from "@/query/brand";
import { GET_TYPES_BY_SLUG_QUERY } from "@/query/type";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";

import { bongPriceRows } from "@/lib/bongPriceTable";
import {
  categoryMetadataText,
  getCategoryPriceRange
} from "@/lib/categoryPrice";
import { listingCityMenu } from "@/lib/landingCityLinks";
import {
  isLaterListPage,
  listPageHeading,
  listPageText
} from "@/lib/listPageText";
import { listingFilter } from "@/lib/listingFilter";
import { listingIntro } from "@/lib/listingIntro";
import { getListingRobots } from "@/lib/listingRobots";
import {
  type ListSearchParams,
  canonicalListPage,
  getInitialProductList
} from "@/lib/productList";
import { requireListingType } from "@/lib/requireListingType";
import { cachedQuery, getCachedQuery } from "@/lib/server";
import { listingTypeSections } from "@/lib/typeTextSections";
import { typeArticleSlugs } from "@/utils/catalog/bong";
import { filterLandingRedirect } from "@/utils/catalog/filterLanding";
import { encodeFilterPage } from "@/utils/catalog/filterPageKey";
import {
  hasTypePriceTable,
  hasTypePriceTitle,
  typeFaqTitle
} from "@/utils/catalog/listingType";
import { priceTableMonth } from "@/utils/catalog/priceTable";
import { checkImageFormat, getLocale } from "@/utils/helpers";
import { buildAlternates } from "@/utils/seo/alternates";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { faqPageJsonLd } from "@/utils/seo/faqJsonLd";
import { productItemListJsonLd } from "@/utils/seo/itemListJsonLd";
import { SITE_NAME, SITE_OPEN_GRAPH_IMAGES } from "@/utils/seo/openGraph";
import { Category } from "@/utils/types";

export const dynamic = "force-dynamic";
export const maxDuration = 45;

const breadcrumbSegments = (params: { type: string }) => [
  { slug: "bong" },
  { slug: params.type }
];

export default async function BongType(props: {
  params: Promise<{ locale: "uk" | "ru"; type: string }>;
  searchParams: Promise<ListSearchParams>;
}) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const locale = getLocale(params);
  const entry = await requireListingType(locale, "Bong", params.type);
  const t = await getTranslations({
    locale,
    namespace: `Bong.Types.${params.type}`
  });

  const page = `/bong/${params.type}`;
  const landingRedirect = filterLandingRedirect(locale, page, searchParams);
  if (landingRedirect) redirect(landingRedirect);
  const [{ data, loading }, initialList, filter] = await Promise.all([
    getCachedQuery({
      params,
      query: GET_BRANDS_BY_TYPE_SLUG_QUERY,
      variables: {
        slugType: params.type,
        category: Category.BONG
      }
    }),
    getInitialProductList({
      locale: params.locale,
      searchParams,
      category: Category.BONG,
      type: params.type,
      path: `bong/${params.type}`
    }),
    listingFilter({
      locale,
      category: Category.BONG,
      page,
      type: params.type,
      searchParams
    })
  ]);
  const brands = data.brands.data;
  const laterPage = isLaterListPage(searchParams);
  const intro = laterPage
    ? undefined
    : await listingIntro(entry.intro, () =>
        getCategoryPriceRange(Category.BONG, undefined, params.type)
      );
  const [ownSections, cityMenu, priceRows] = await Promise.all([
    listingTypeSections(entry, Category.BONG, params.type),
    listingCityMenu(locale, {
      category: Category.BONG,
      type: params.type
    }),
    !laterPage && hasTypePriceTable(entry)
      ? bongPriceRows(locale, params.type, (role) =>
          t(`priceTable.roles.${role}`)
        )
      : []
  ]);
  const articleSlugs = laterPage ? [] : typeArticleSlugs(params.type);

  const breadcrumbs = await getBreadcrumbProps(
    locale,
    breadcrumbSegments(params)
  );

  return (
    <>
      <Head
        structuredData={
          laterPage ? undefined : faqPageJsonLd(t.raw("faq")) ?? undefined
        }
      />
      <Breadcrumb {...breadcrumbs} />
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
        list={brands.length ? brands : null}
        category={Category.BONG}
        type={params.type}
        sibling={params.type}
        defaultPageFilter={encodeFilterPage(page)}
        filterMissing={filter.filterMissing}
        initialFilter={filter.initialFilter}
      />
      <Head structuredData={productItemListJsonLd(locale, initialList)} />
      {articleSlugs.length ? (
        <SectionArticles locale={locale} slugs={articleSlugs} />
      ) : null}
      {laterPage ? null : (
        <SectionText
          sections={[...ownSections, ...(cityMenu?.sections ?? [])]}
          locale={locale}
        >
          {priceRows.length ? (
            <PriceTable
              caption={t("priceTable.caption", {
                month: priceTableMonth(locale)
              })}
              roleLabel={t("priceTable.role")}
              productLabel={t("priceTable.product")}
              priceLabel={t("priceTable.price")}
              rows={priceRows}
              formatPrice={(price) =>
                t("priceTable.priceValue", { price: String(price) })
              }
            />
          ) : null}
          {cityMenu && (
            <CityMenu summary={cityMenu.summary} links={cityMenu.links} />
          )}
        </SectionText>
      )}
      {laterPage ? null : (
        <SectionFAQ
          nameTranslations={`Bong.Types.${params.type}`}
          title={typeFaqTitle(entry)}
          params={params}
        />
      )}
    </>
  );
}

export async function generateMetadata(props: {
  params: Promise<{ locale: "uk" | "ru"; type: string }>;
  searchParams: Promise<ListSearchParams>;
}) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const locale = getLocale(params);
  const entry = await requireListingType(locale, "Bong", params.type);
  const t = await getTranslations({
    locale,
    namespace: `Bong.Types.${params.type}.Metadata`
  });
  const [{ data }, text] = await Promise.all([
    cachedQuery({
      query: GET_TYPES_BY_SLUG_QUERY,
      variables: {
        slug: params.type
      }
    }),
    hasTypePriceTitle(entry)
      ? categoryMetadataText(Category.BONG, t, { type: params.type })
      : { title: t("title"), description: t("description") }
  ]);
  const image =
    data.types?.data?.at(0)?.attributes?.logo?.data?.attributes?.url;
  const { title, description } = await listPageText(
    locale,
    searchParams,
    text,
    breadcrumbSegments(params),
    {
      heading: (
        await getTranslations({
          locale,
          namespace: `Bong.Types.${params.type}`
        })
      )("title")
    }
  );
  return {
    title,
    description,
    robots: await getListingRobots({
      locale,
      searchParams,
      category: Category.BONG,
      type: params.type
    }),
    alternates: buildAlternates(
      locale,
      `bong/${params.type}`,
      canonicalListPage(searchParams)
    ),
    openGraph: {
      title,
      description,
      siteName: SITE_NAME,
      type: "website",
      images: image
        ? [
            {
              url: image,
              type: checkImageFormat(image),
              width: 200,
              height: 200,
              secureUrl: image
            }
          ]
        : SITE_OPEN_GRAPH_IMAGES,
      url: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/bong/${params.type}`,
      locale: locale === "uk" ? "uk_UA" : "ru_UA"
    }
  };
}
