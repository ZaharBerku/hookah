import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { Head } from "@/componets/molecules/Head";
import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import {
  SectionText,
  type TextSection
} from "@/componets/organisms/SectionText";
import { BrandPage } from "@/componets/pages/BrandPage";
import { ProductsPage } from "@/componets/pages/ProductsPage";
import { getMessages } from "next-intl/server";
import { notFound } from "next/navigation";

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
  landingPath
} from "@/utils/catalog/catalogLandings";
import { getLocale } from "@/utils/helpers";
import { buildAlternates } from "@/utils/seo/alternates";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { faqPageJsonLd } from "@/utils/seo/faqJsonLd";
import { SITE_OPEN_GRAPH_IMAGES } from "@/utils/seo/openGraph";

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
  faq: unknown;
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
    crumbName: landingCrumbName(messages, sectionKey)
  };
}

export async function catalogLandingPage(
  sectionKey: LandingSectionKey,
  slug: string,
  { params, searchParams }: CatalogLandingPageProps
) {
  const locale = getLocale(params);
  const { landing, entry, section, crumbName } = await requireLanding(
    locale,
    sectionKey,
    slug
  );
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
  const parts = section.path.split("/");
  const crumbs = parts.map((part, index) =>
    crumbName && index === parts.length - 1
      ? { slug: part, name: crumbName }
      : { slug: part }
  );

  return (
    <>
      <Head structuredData={faqPageJsonLd(entry.faq) ?? undefined} />
      <Breadcrumb
        {...await getBreadcrumbProps(locale, [
          ...crumbs,
          { slug, name: entry.name }
        ])}
      />
      {brandSlug ? (
        <BrandPage
          initialList={initialList}
          loading={false}
          label={label}
          slugBrand={brandSlug}
          category={category}
          landing={landing.filter ?? undefined}
          defaultPageFilter={filterPage}
        />
      ) : (
        <ProductsPage
          initialList={initialList}
          loading={false}
          label={label}
          list={null}
          category={category}
          type={type}
          landing={landing.filter ?? undefined}
          defaultPageFilter={filterPage}
          filterMissing={filterMissing}
        />
      )}
      <SectionText
        sections={
          section.deliveryFirst
            ? [...(entry.delivery ?? []), ...(entry.sections ?? [])]
            : [...(entry.sections ?? []), ...(entry.delivery ?? [])]
        }
        locale={locale}
      />
      <SectionFAQ
        nameTranslations={landingNamespace(landing)}
        params={params}
      />
    </>
  );
}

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
  const { title, description } = await listPageText(
    locale,
    searchParams,
    entry.Metadata
  );
  const path = landingPath(landing);
  return {
    title,
    description,
    robots: landing.indexable
      ? await getListingRobots({
          locale,
          searchParams,
          category: section.category,
          type: section.type,
          brandSlug: section.brandSlug,
          landing: landing.filter
        })
      : { index: false, follow: true },
    alternates: buildAlternates(locale, path, canonicalListPage(searchParams)),
    openGraph: {
      title,
      description,
      siteName: entry.Metadata.title,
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
