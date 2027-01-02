import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { Head } from "@/componets/molecules/Head";
import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import { SectionText } from "@/componets/organisms/SectionText";
import { ProductsPage } from "@/componets/pages/ProductsPage";
import { GET_BRANDS_BY_TYPE_SLUG_QUERY } from "@/query/brand";
import { GET_TYPES_BY_SLUG_QUERY } from "@/query/type";
import { getTranslations } from "next-intl/server";

import {
  categoryMetadataText,
  getCategoryPriceRange
} from "@/lib/categoryPrice";
import {
  isLaterListPage,
  listPageHeading,
  listPageText
} from "@/lib/listPageText";
import { listingFilterOrShared } from "@/lib/listingFilter";
import { listingIntro } from "@/lib/listingIntro";
import { getListingRobots } from "@/lib/listingRobots";
import { listingShortcuts } from "@/lib/listingShortcuts";
import {
  type ListSearchParams,
  canonicalListPage,
  getInitialProductList
} from "@/lib/productList";
import { requireListingType } from "@/lib/requireListingType";
import { cachedQuery, getCachedQuery } from "@/lib/server";
import { subtypeChips } from "@/lib/subtypes";
import { listingTypeSections } from "@/lib/typeTextSections";
import { encodeFilterPage } from "@/utils/catalog/filterPageKey";
import { hasTypePriceTitle, typeFaqTitle } from "@/utils/catalog/listingType";
import { subtypesCoverType } from "@/utils/catalog/subtypes";
import { checkImageFormat, getLocale } from "@/utils/helpers";
import { buildAlternates } from "@/utils/seo/alternates";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { faqPageJsonLd } from "@/utils/seo/faqJsonLd";
import { productItemListJsonLd } from "@/utils/seo/itemListJsonLd";
import { SITE_NAME } from "@/utils/seo/openGraph";
import { Category } from "@/utils/types";

export const dynamic = "force-dynamic";
export const maxDuration = 45;

const breadcrumbSegments = (params: { type: string }) => [
  { slug: "accessory" },
  { slug: params.type }
];

export default async function CoalType(props: {
  params: Promise<{ locale: "uk" | "ru"; type: string }>;
  searchParams: Promise<ListSearchParams>;
}) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const locale = getLocale(params);
  const entry = await requireListingType(locale, "Accessory", params.type);
  const t = await getTranslations({
    locale,
    namespace: `Accessory.Types.${params.type}`
  });

  const subtypes = subtypesCoverType(params.type)
    ? await subtypeChips(locale, params.type)
    : [];
  const [brands, initialList, filter, sections] = await Promise.all([
    subtypes.length
      ? null
      : getCachedQuery({
          params,
          query: GET_BRANDS_BY_TYPE_SLUG_QUERY,
          variables: {
            slugType: params.type,
            category: Category.ACCESSORY
          }
        }),
    getInitialProductList({
      locale: params.locale,
      searchParams,
      category: Category.ACCESSORY,
      type: params.type,
      path: `accessory/${params.type}`
    }),
    listingFilterOrShared({
      locale,
      category: Category.ACCESSORY,
      page: `/accessory/${params.type}`,
      fallback: "/accessory/*",
      type: params.type,
      searchParams
    }),
    listingTypeSections(entry, Category.ACCESSORY, params.type)
  ]);
  const laterPage = isLaterListPage(searchParams);
  const intro = laterPage
    ? undefined
    : await listingIntro(entry.intro, () =>
        getCategoryPriceRange(Category.ACCESSORY, undefined, params.type)
      );
  const list = brands
    ? brands.data.brands.data
    : subtypes.map(({ slug, name, logo }) => ({
        id: slug,
        attributes: {
          name,
          slug,
          ...(logo && { logo: { data: { attributes: { url: logo } } } })
        }
      }));

  const breadcrumbs = await getBreadcrumbProps(
    getLocale(params),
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
        loading={brands?.loading ?? false}
        label={await listPageHeading(
          locale,
          searchParams,
          t("title"),
          breadcrumbs
        )}
        intro={intro}
        list={list}
        category={Category.ACCESSORY}
        type={params.type}
        sibling={params.type}
        defaultPageFilter={encodeFilterPage(filter.page)}
        filterMissing={filter.filterMissing}
        initialFilter={filter.initialFilter}
      />
      <Head structuredData={productItemListJsonLd(locale, initialList)} />
      {await listingShortcuts({
        locale,
        category: Category.ACCESSORY,
        searchParams,
        initialList,
        type: params.type,
        brands: filter.initialFilter?.brands
      })}
      {laterPage ? null : <SectionText sections={sections} locale={locale} />}
      {laterPage ? null : (
        <SectionFAQ
          nameTranslations={`Accessory.Types.${params.type}`}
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
  const entry = await requireListingType(locale, "Accessory", params.type);
  const t = await getTranslations({
    locale,
    namespace: `Accessory.Types.${params.type}.Metadata`
  });
  const [{ data }, text] = await Promise.all([
    cachedQuery({
      query: GET_TYPES_BY_SLUG_QUERY,
      variables: {
        slug: params.type
      }
    }),
    hasTypePriceTitle(entry)
      ? categoryMetadataText(Category.ACCESSORY, t, { type: params.type })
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
          namespace: `Accessory.Types.${params.type}`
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
      category: Category.ACCESSORY,
      type: params.type
    }),
    alternates: buildAlternates(
      locale,
      `accessory/${params.type}`,
      canonicalListPage(searchParams)
    ),
    openGraph: {
      title,
      description,
      siteName: SITE_NAME,
      type: "website",
      images: [
        {
          url: image,
          type: checkImageFormat(image),
          width: 200,
          height: 200,
          secureUrl: image
        }
      ],
      url: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/accessory/${params.type}`,
      locale: locale === "uk" ? "uk_UA" : "ru_UA"
    }
  };
}
