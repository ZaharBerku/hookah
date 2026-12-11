import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { Head } from "@/componets/molecules/Head";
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

import { withLandingCitySections } from "@/lib/landingCityLinks";
import {
  getLandingSelection,
  getLandingSelectionGroups
} from "@/lib/landingSelection";
import { listPageHeading, listPageText } from "@/lib/listPageText";
import { listingFilterMissing } from "@/lib/listingFilter";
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
  landingSectionText
} from "@/utils/catalog/catalogLandings";
import { NO_PROMO_CATEGORIES } from "@/utils/catalog/categories";
import { encodeFilterPage } from "@/utils/catalog/filterPageKey";
import {
  type CandidateProduct,
  shownPrice
} from "@/utils/catalog/landingSelections";
import { getLocale } from "@/utils/helpers";
import { buildAlternates } from "@/utils/seo/alternates";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { faqPageJsonLd } from "@/utils/seo/faqJsonLd";
import { productItemListJsonLd } from "@/utils/seo/itemListJsonLd";
import { SITE_NAME, SITE_OPEN_GRAPH_IMAGES } from "@/utils/seo/openGraph";

export type CatalogLandingPageProps = {
  params: { locale: "uk" | "ru" };
  searchParams: ListSearchParams;
};

type LandingTexts = {
  name: string;
  title: string;
  Metadata: { title: string; description: string };
  sections?: TextSection[];
  delivery?: TextSection[];
  prices?: Record<string, string>;
  shafts?: { title: string; note: string };
  faq: { title: string; subtitle: string }[];
  faqTitle?: string;
};

type SelectionGroups = Awaited<ReturnType<typeof getLandingSelectionGroups>>;

const fillPrices = (text: string, values: Record<string, number>) =>
  text.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match
  );

const pricesOf = (products: unknown[]) =>
  products
    .map((product) => shownPrice(product as CandidateProduct))
    .filter((price) => price > 0)
    .sort((a, b) => a - b);

// Mid range: the middle half of the hookahs shown, by price.
const pricesSection = (
  texts: Record<string, string> | undefined,
  { assembled, shafts }: SelectionGroups
): TextSection | undefined => {
  if (!texts) return;
  const whole = pricesOf(assembled);
  const parts = pricesOf(shafts);
  const sentences: string[] = [];
  if (whole.length >= 4) {
    const quarter = Math.floor(whole.length / 4);
    sentences.push(
      fillPrices(texts.assembled, {
        min: whole[0],
        max: whole[whole.length - 1],
        midLow: whole[quarter],
        midHigh: whole[whole.length - 1 - quarter]
      })
    );
  } else if (whole.length >= 2) {
    sentences.push(
      fillPrices(texts.assembledRange, {
        min: whole[0],
        max: whole[whole.length - 1]
      })
    );
  }
  if (parts.length >= 2) {
    sentences.push(
      fillPrices(texts.shafts, { min: parts[0], max: parts[parts.length - 1] })
    );
  }
  if (!sentences.length) return;
  return {
    title: texts.title,
    paragraphs: [sentences.join(" "), ...(texts.sister ? [texts.sister] : [])]
  };
};

const filterPageOf = ({ path, brandSlug }: LandingSection) =>
  brandSlug ? `/${path.split("/")[0]}/*` : `/${path}`;

async function requireLanding(
  locale: "uk" | "ru",
  sectionKey: LandingSectionKey,
  slug: string
) {
  const landing = catalogLandingOf(sectionKey, slug);
  const messages = await getMessages({ locale });
  const entry = getCatalogLandingMessages(messages, sectionKey, slug) as
    | LandingTexts
    | undefined;
  if (!landing || !entry) notFound();
  const section: LandingSection = LANDING_SECTIONS[sectionKey];
  return {
    landing,
    entry,
    section,
    crumbName: landingCrumbName(messages, sectionKey),
    allProducts: landingSectionText(messages, sectionKey, "allProducts")
  };
}

async function selectionContent(
  locale: "uk" | "ru",
  { landing, entry, section, allProducts }: Landing,
  searchParams: ListSearchParams,
  groups?: SelectionGroups
) {
  const all = {
    href: `/${locale}/${section.path}`,
    label: allProducts ?? entry.name
  };
  if (groups) {
    const { assembled, shafts } = groups;
    return (
      <LandingSelection
        label={entry.title}
        products={assembled.length ? assembled : shafts}
        groups={
          assembled.length && entry.shafts
            ? [{ ...entry.shafts, products: shafts }]
            : []
        }
        all={all}
      />
    );
  }
  const products = await getLandingSelection(locale, landing, searchParams);
  return <LandingSelection label={entry.title} products={products} all={all} />;
}

async function listingContent(
  locale: "uk" | "ru",
  { landing, entry, section }: Landing,
  searchParams: ListSearchParams
) {
  const { category, type, brandSlug } = section;
  const filterPage = filterPageOf(section);
  const listing = { category, type, brandSlug, landing: landing.filter };
  const [initialList, filterMissing] = await Promise.all([
    getInitialProductList({ locale, searchParams, ...listing }),
    brandSlug
      ? undefined
      : listingFilterMissing({ locale, page: filterPage, type, searchParams })
  ]);
  const label = await listPageHeading(locale, searchParams, entry.title);
  const content = brandSlug ? (
    <BrandPage
      key="list"
      initialList={initialList}
      loading={false}
      label={label}
      slugBrand={brandSlug}
      category={category}
      defaultPageFilter={encodeFilterPage(filterPage)}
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
      filterMissing={filterMissing}
    />
  );
  return [
    <Head
      key="item-list"
      structuredData={
        landing.indexable &&
        !(NO_PROMO_CATEGORIES as readonly string[]).includes(category)
          ? productItemListJsonLd(locale, initialList)
          : undefined
      }
    />,
    content
  ];
}

type Landing = Awaited<ReturnType<typeof requireLanding>>;

export async function catalogLandingPage(
  sectionKey: LandingSectionKey,
  slug: string,
  { params, searchParams }: CatalogLandingPageProps
) {
  const locale = getLocale(params);
  const found = await requireLanding(locale, sectionKey, slug);
  const { landing, entry, section, crumbName } = found;
  const parts = section.path.split("/");
  const crumbs = parts.map((part, index) =>
    crumbName && index === parts.length - 1
      ? { slug: part, name: crumbName }
      : { slug: part }
  );

  const groups = landing.selection?.rule
    ? await getLandingSelectionGroups(locale, landing, searchParams)
    : undefined;
  const prices = groups ? pricesSection(entry.prices, groups) : undefined;
  const sections = landing.city
    ? await withLandingCitySections(
        locale,
        sectionKey,
        entry.sections ?? [],
        slug
      )
    : entry.sections ?? [];

  return (
    <>
      <Head structuredData={faqPageJsonLd(entry.faq) ?? undefined} />
      <Breadcrumb
        {...await getBreadcrumbProps(locale, [
          ...crumbs,
          { slug, name: entry.name }
        ])}
      />
      {landing.selection
        ? await selectionContent(locale, found, searchParams, groups)
        : await listingContent(locale, found, searchParams)}
      <SectionText
        sections={[
          ...(entry.delivery ?? []),
          ...(prices ? [prices] : []),
          ...sections
        ]}
        locale={locale}
      />
      <SectionFAQ
        nameTranslations={landingNamespace(landing)}
        title={entry.faqTitle}
        faq={entry.faq}
        params={params}
      />
    </>
  );
}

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
  { params, searchParams }: CatalogLandingPageProps
) {
  const locale = getLocale(params);
  const { landing, entry, section } = await requireLanding(
    locale,
    sectionKey,
    slug
  );
  const { title, description } = landing.selection
    ? entry.Metadata
    : await listPageText(locale, searchParams, entry.Metadata);
  const path = landingPath(landing);
  const robots =
    !landing.indexable ||
    (landing.city && !landing.selection && canonicalListPage(searchParams) > 1)
      ? { index: false, follow: true }
      : landing.selection
        ? await selectionRobots(locale, landing, searchParams)
        : await getListingRobots({
            locale,
            searchParams,
            category: section.category,
            type: section.type,
            brandSlug: section.brandSlug,
            landing: landing.filter
          });
  return {
    title,
    description,
    robots,
    alternates: landing.selection
      ? buildAlternates(locale, path)
      : buildAlternates(locale, path, canonicalListPage(searchParams)),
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
