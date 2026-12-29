import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { Head } from "@/componets/molecules/Head";
import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import { SectionText } from "@/componets/organisms/SectionText";
import { ProductsPage } from "@/componets/pages/ProductsPage";
import { GET_TYPES_BY_SLUG_QUERY } from "@/query/type";
import { getMessages } from "next-intl/server";
import { notFound } from "next/navigation";

import {
  isLaterListPage,
  listPageHeading,
  listPageText
} from "@/lib/listPageText";
import { listingFilter } from "@/lib/listingFilter";
import { getListingRobots } from "@/lib/listingRobots";
import {
  type ListSearchParams,
  canonicalListPage,
  getInitialProductList
} from "@/lib/productList";
import { requireListingType } from "@/lib/requireListingType";
import { cachedQuery } from "@/lib/server";
import { landingOf } from "@/utils/catalog/bong";
import { encodeFilterPage } from "@/utils/catalog/filterPageKey";
import {
  getLandingMessages,
  typeTextSections
} from "@/utils/catalog/listingType";
import { checkImageFormat, getLocale } from "@/utils/helpers";
import { buildAlternates } from "@/utils/seo/alternates";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { faqPageJsonLd } from "@/utils/seo/faqJsonLd";
import { productItemListJsonLd } from "@/utils/seo/itemListJsonLd";
import { SITE_NAME, SITE_OPEN_GRAPH_IMAGES } from "@/utils/seo/openGraph";
import { Category } from "@/utils/types";

const breadcrumbSegments = (type: string, slug: string, name: string) => [
  { slug: "bong" },
  { slug: type },
  { slug, name }
];

export type LandingPageProps = {
  params: Promise<{ locale: "uk" | "ru"; type: string }>;
  searchParams: Promise<ListSearchParams>;
};

type LandingTexts = {
  name: string;
  title: string;
  Metadata: { title: string; description: string };
  sections?: unknown;
  faq: unknown;
};

export async function requireLanding(
  locale: "uk" | "ru",
  type: string,
  slug: string
) {
  await requireListingType(locale, "Bong", type);
  const landing = landingOf(type, slug);
  const entry = getLandingMessages(
    await getMessages({ locale }),
    type,
    slug
  ) as LandingTexts | undefined;
  if (!landing || !entry) notFound();
  return { landing, entry };
}

export async function landingListingPage(
  slug: string,
  props: LandingPageProps
) {
  const params = await props.params;
  const searchParams = await props.searchParams;
  const locale = getLocale(params);
  const { type } = params;
  const { landing, entry } = await requireLanding(locale, type, slug);
  const page = `/bong/${type}`;
  const [initialList, filter] = await Promise.all([
    getInitialProductList({
      locale,
      searchParams,
      category: Category.BONG,
      type,
      landing: landing.filter,
      path: `bong/${type}/${slug}`
    }),
    listingFilter({ locale, category: Category.BONG, page, type, searchParams })
  ]);

  const breadcrumbs = await getBreadcrumbProps(
    locale,
    breadcrumbSegments(type, slug, entry.name)
  );

  return (
    <>
      <Head
        structuredData={
          isLaterListPage(searchParams)
            ? undefined
            : faqPageJsonLd(entry.faq) ?? undefined
        }
      />
      <Breadcrumb {...breadcrumbs} />
      <ProductsPage
        initialList={initialList}
        loading={false}
        label={await listPageHeading(
          locale,
          searchParams,
          entry.title,
          breadcrumbs
        )}
        list={null}
        category={Category.BONG}
        type={type}
        landing={landing.filter}
        defaultPageFilter={encodeFilterPage(page)}
        filterMissing={filter.filterMissing}
        initialFilter={filter.initialFilter}
      />
      <Head structuredData={productItemListJsonLd(locale, initialList)} />
      {isLaterListPage(searchParams) ? null : (
        <SectionText sections={typeTextSections(entry)} locale={locale} />
      )}
      {isLaterListPage(searchParams) ? null : (
        <SectionFAQ
          nameTranslations={`Bong.Types.${type}.Landings.${slug}`}
          params={params}
        />
      )}
    </>
  );
}

export async function landingListingMetadata(
  slug: string,
  props: LandingPageProps
) {
  const params = await props.params;
  const searchParams = await props.searchParams;
  const locale = getLocale(params);
  const { type } = params;
  const { landing, entry } = await requireLanding(locale, type, slug);
  const { data } = await cachedQuery({
    query: GET_TYPES_BY_SLUG_QUERY,
    variables: { slug: type }
  });
  const image =
    data.types?.data?.at(0)?.attributes?.logo?.data?.attributes?.url;
  const { title, description } = await listPageText(
    locale,
    searchParams,
    entry.Metadata,
    breadcrumbSegments(type, slug, entry.name),
    { heading: entry.title }
  );
  return {
    title,
    description,
    robots: await getListingRobots({
      locale,
      searchParams,
      category: Category.BONG,
      type,
      landing: landing.filter
    }),
    alternates: buildAlternates(
      locale,
      `bong/${type}/${slug}`,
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
      url: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/bong/${type}/${slug}`,
      locale: locale === "uk" ? "uk_UA" : "ru_UA"
    }
  };
}
