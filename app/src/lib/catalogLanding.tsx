import { Typography } from "@/componets/atoms/Typography";
import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { Head } from "@/componets/molecules/Head";
import { CityDelivery } from "@/componets/organisms/CityDelivery";
import { LandingSelection } from "@/componets/organisms/LandingSelection";
import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import {
  SectionText,
  type TextSection
} from "@/componets/organisms/SectionText";
import { BrandPage } from "@/componets/pages/BrandPage";
import { ProductsPage } from "@/componets/pages/ProductsPage";
import { getMessages } from "next-intl/server";
import { notFound } from "next/navigation";

import { loadCityReviews } from "@/lib/cityReviews";
import { getLandingSelection } from "@/lib/landingSelection";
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
import {
  LANDING_SECTIONS,
  type LandingSection,
  type LandingSectionKey,
  catalogLandingOf,
  getCatalogLandingMessages,
  landingCrumbName,
  landingNamespace,
  landingPath,
  sameCityLandings
} from "@/utils/catalog/catalogLandings";
import { NO_PROMO_CATEGORIES } from "@/utils/catalog/categories";
import {
  cityDeliveryBlock,
  cityReviewsHeading,
  citySelectionTexts,
  sameCityText,
  withDeliveryFacts
} from "@/utils/catalog/cityDelivery";
import { encodeFilterPage } from "@/utils/catalog/filterPageKey";
import { getLocale } from "@/utils/helpers";
import { buildAlternates } from "@/utils/seo/alternates";
import {
  type BreadcrumbProps,
  getBreadcrumbProps
} from "@/utils/seo/breadcrumbs";
import { faqPageJsonLd } from "@/utils/seo/faqJsonLd";
import {
  cityItemListJsonLd,
  productItemListJsonLd
} from "@/utils/seo/itemListJsonLd";
import { SITE_NAME, SITE_OPEN_GRAPH_IMAGES } from "@/utils/seo/openGraph";

export type CatalogLandingPageProps = {
  params: Promise<{ locale: "uk" | "ru" }>;
  searchParams: Promise<ListSearchParams>;
};

type LandingTexts = {
  name: string;
  title: string;
  Metadata: { title: string; description: string };
  sections?: TextSection[];
  delivery?: TextSection[];
  selectionHeading?: string;
  selectionText?: string;
  selectionAll?: string;
  faq: { title: string; subtitle: string }[];
  faqTitle?: string;
};

const filterPageOf = ({ path, brandSlug }: LandingSection) =>
  brandSlug ? `/${path.split("/")[0]}/*` : `/${path}`;

async function loadLanding(
  locale: "uk" | "ru",
  sectionKey: LandingSectionKey,
  slug: string
) {
  const landing = catalogLandingOf(sectionKey, slug);
  if (!landing) notFound();
  const messages = await getMessages({ locale });
  const texts = getCatalogLandingMessages(messages, sectionKey, slug) as
    | LandingTexts
    | undefined;
  if (!texts && !landing.city) notFound();
  if (!texts) return;
  const entry = landing.city
    ? withDeliveryFacts(messages, texts, sectionKey, slug)
    : texts;
  const section: LandingSection = LANDING_SECTIONS[sectionKey];
  const crumbName = landingCrumbName(messages, sectionKey);
  const parts = section.path.split("/");
  const breadcrumbSegments = parts.map((part, index) =>
    crumbName && index === parts.length - 1
      ? { slug: part, name: crumbName }
      : { slug: part }
  );
  breadcrumbSegments.push({ slug, name: entry.name });
  return {
    landing,
    entry,
    section,
    messages,
    breadcrumbSegments
  };
}

async function listingContent(
  locale: "uk" | "ru",
  { landing, entry, section }: Landing,
  searchParams: ListSearchParams,
  breadcrumbs: BreadcrumbProps
) {
  const { category, type, brandSlug } = section;
  const filterPage = filterPageOf(section);
  const listing = { category, type, brandSlug, landing: landing.filter };
  const [initialList, filter] = await Promise.all([
    getInitialProductList({
      locale,
      searchParams,
      ...listing,
      path: landingPath(landing)
    }),
    listingFilter({
      locale,
      category,
      page: filterPage,
      type,
      brandSlug,
      searchParams
    })
  ]);
  const label = await listPageHeading(
    locale,
    searchParams,
    entry.title,
    breadcrumbs
  );
  const content = brandSlug ? (
    <BrandPage
      key="list"
      initialList={initialList}
      loading={false}
      label={label}
      slugBrand={brandSlug}
      category={category}
      defaultPageFilter={encodeFilterPage(filterPage)}
      filterMissing={filter.filterMissing}
      initialFilter={filter.initialFilter}
    />
  ) : (
    <ProductsPage
      key="list"
      initialList={initialList}
      loading={false}
      label={label}
      list={null}
      category={category}
      type={type}
      landing={landing.filter ?? undefined}
      defaultPageFilter={encodeFilterPage(filterPage)}
      filterMissing={filter.filterMissing}
      initialFilter={filter.initialFilter}
    />
  );
  const promoted = !(NO_PROMO_CATEGORIES as readonly string[]).includes(
    category
  );
  return [
    <Head
      key="item-list"
      structuredData={
        !promoted && landing.city && initialList?.pagination.page === 1
          ? cityItemListJsonLd(locale, initialList.products)
          : undefined
      }
    />,
    content,
    <Head
      key="product-item-list"
      structuredData={
        promoted ? productItemListJsonLd(locale, initialList) : undefined
      }
    />
  ];
}

async function selectionContent(
  locale: "uk" | "ru",
  { landing, entry, section, messages }: Landing,
  searchParams: ListSearchParams
) {
  const products = await getLandingSelection(locale, landing, searchParams);
  const texts = landing.city
    ? citySelectionTexts(messages, landing.section, landing.slug)
    : { heading: entry.selectionHeading, all: entry.selectionAll };
  return (
    <LandingSelection
      label={entry.title}
      heading={texts?.heading}
      intro={
        landing.city
          ? entry.sections?.flatMap(({ paragraphs }) => paragraphs)
          : undefined
      }
      locale={locale}
      text={entry.selectionText}
      products={products}
      all={{
        href: `/${locale}/${section.path}`,
        label: texts?.all ?? entry.name
      }}
    />
  );
}

type Landing = NonNullable<Awaited<ReturnType<typeof loadLanding>>>;

const cityDelivery = (
  locale: "uk" | "ru",
  { landing, messages, entry }: Landing
) => {
  const { adultsOnly }: LandingSection = LANDING_SECTIONS[landing.section];
  const block = cityDeliveryBlock(messages, landing.section, landing.slug, {
    adultsOnly,
    linkedInFaq: true
  });
  if (!block) return null;
  const sameCity = sameCityText(
    messages,
    landing.slug,
    sameCityLandings(landing, messages).map((other) => ({
      section: other.section,
      href: `/${locale}/${landingPath(other)}`
    }))
  );
  return (
    <CityDelivery
      block={block}
      paragraphs={entry.delivery?.flatMap(({ paragraphs }) => paragraphs)}
      sameCity={sameCity}
      locale={locale}
    />
  );
};

async function cityReviews(
  locale: "uk" | "ru",
  { landing, messages }: Landing
) {
  const title = cityReviewsHeading(messages, landing.slug);
  if (!title) return null;
  const reviews = await loadCityReviews(locale, landing);
  if (!reviews.length) return null;
  return (
    <section className="flex flex-col w-full max-w-4xl gap-4 mt-24 mx-auto">
      <Typography
        tag="h2"
        variant="h3"
        className="!text-base-lg"
        text={title}
      />
      <ul className="grid gap-4 sm:grid-cols-2">
        {reviews.map(({ id, product, firstName, rating, text }) => (
          <li
            key={id}
            className="flex flex-col gap-2 rounded-lg border p-4 text-sm"
          >
            <p className="font-medium">{product}</p>
            <p>
              {firstName} · {rating}/5
            </p>
            {text ? <p className="whitespace-pre-wrap">{text}</p> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

export async function catalogLandingPage(
  sectionKey: LandingSectionKey,
  slug: string,
  props: CatalogLandingPageProps
) {
  const params = await props.params;
  const searchParams = await props.searchParams;
  const locale = getLocale(params);
  const found = await loadLanding(locale, sectionKey, slug);
  if (!found) notFound();
  const { landing, entry, breadcrumbSegments } = found;
  const laterPage = !landing.selection && isLaterListPage(searchParams);
  const breadcrumbs = await getBreadcrumbProps(locale, breadcrumbSegments);

  const [listing, reviews] = await Promise.all([
    landing.selection
      ? selectionContent(locale, found, searchParams)
      : listingContent(locale, found, searchParams, breadcrumbs),
    landing.city && !laterPage ? cityReviews(locale, found) : null
  ]);

  return (
    <>
      <Head
        structuredData={
          laterPage ? undefined : faqPageJsonLd(entry.faq) ?? undefined
        }
      />
      <Breadcrumb {...breadcrumbs} />
      {listing}
      {laterPage || !landing.city ? null : cityDelivery(locale, found)}
      {laterPage || (landing.city && landing.selection) ? null : (
        <SectionText sections={entry.sections ?? []} locale={locale} />
      )}
      {reviews}
      {laterPage ? null : (
        <SectionFAQ
          nameTranslations={landingNamespace(landing)}
          title={entry.faqTitle}
          faq={entry.faq}
          params={params}
        />
      )}
    </>
  );
}

// A selection is one page; with nothing in stock it stays out of the index.
const selectionRobots = async (
  locale: "uk" | "ru",
  landing: Landing["landing"],
  searchParams: ListSearchParams
) =>
  (await getLandingSelection(locale, landing, searchParams)).length
    ? undefined
    : { index: false, follow: true };

export async function catalogLandingMetadata(
  sectionKey: LandingSectionKey,
  slug: string,
  props: CatalogLandingPageProps
) {
  const params = await props.params;
  const searchParams = await props.searchParams;
  const locale = getLocale(params);
  const found = await loadLanding(locale, sectionKey, slug);
  if (!found) return { robots: { index: false, follow: true } };
  const { landing, entry, section, breadcrumbSegments } = found;
  const { title, description } = landing.selection
    ? entry.Metadata
    : await listPageText(
        locale,
        searchParams,
        entry.Metadata,
        breadcrumbSegments,
        { heading: entry.title }
      );
  const path = landingPath(landing);
  const page = landing.selection ? 1 : canonicalListPage(searchParams);
  // A city page indexes its first page only; later pages repeat the section listing.
  const robots = landing.selection
    ? await selectionRobots(locale, landing, searchParams)
    : landing.city && page > 1
      ? { index: false, follow: true }
      : await getListingRobots({
          locale,
          searchParams,
          category: section.category,
          type: section.type,
          brandSlug: section.brandSlug,
          landing: landing.filter
        });
  const alternates = buildAlternates(locale, path, page);
  const translated =
    !landing.city ||
    getCatalogLandingMessages(
      await getMessages({ locale: locale === "uk" ? "ru" : "uk" }),
      sectionKey,
      slug
    );
  return {
    title,
    description,
    robots,
    alternates: translated ? alternates : { canonical: alternates.canonical },
    openGraph: {
      title,
      description,
      siteName: SITE_NAME,
      type: "website",
      images: SITE_OPEN_GRAPH_IMAGES,
      url: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/${path}`,
      locale: locale === "uk" ? "uk_UA" : "ru_UA"
    }
  };
}

export const catalogLandingRoute = (
  sectionKey: LandingSectionKey,
  slug: string
) => ({
  Page: (props: CatalogLandingPageProps) =>
    catalogLandingPage(sectionKey, slug, props),
  generateMetadata: (props: CatalogLandingPageProps) =>
    catalogLandingMetadata(sectionKey, slug, props)
});
