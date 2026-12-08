import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { Head } from "@/componets/molecules/Head";
import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import {
  SectionText,
  type TextSection
} from "@/componets/organisms/SectionText";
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
import { hookahLandingOf } from "@/utils/catalog/hookahLandings";
import { getHookahLandingMessages } from "@/utils/catalog/listingType";
import { getLocale } from "@/utils/helpers";
import { buildAlternates } from "@/utils/seo/alternates";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { faqPageJsonLd } from "@/utils/seo/faqJsonLd";
import { SITE_OPEN_GRAPH_IMAGES } from "@/utils/seo/openGraph";
import { Category } from "@/utils/types";

export type HookahLandingPageProps = {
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

const FILTER_PAGE = "/hookah";

async function requireHookahLanding(locale: "uk" | "ru", slug: string) {
  const landing = hookahLandingOf(slug);
  const entry = getHookahLandingMessages(
    await getMessages({ locale }),
    slug
  ) as LandingTexts | undefined;
  if (!landing || !entry) notFound();
  return { landing, entry };
}

export async function hookahLandingPage(
  slug: string,
  { params, searchParams }: HookahLandingPageProps
) {
  const locale = getLocale(params);
  const { landing, entry } = await requireHookahLanding(locale, slug);
  const [initialList, filterMissing] = await Promise.all([
    getInitialProductList({
      locale,
      searchParams,
      category: Category.HOOKAH,
      landing: landing.filter
    }),
    listingFilterMissing({ locale, page: FILTER_PAGE, searchParams })
  ]);

  return (
    <>
      <Head structuredData={faqPageJsonLd(entry.faq) ?? undefined} />
      <Breadcrumb
        {...await getBreadcrumbProps(locale, [
          { slug: "hookah" },
          { slug, name: entry.name }
        ])}
      />
      <ProductsPage
        initialList={initialList}
        loading={false}
        label={await listPageHeading(locale, searchParams, entry.title)}
        list={null}
        category={Category.HOOKAH}
        landing={landing.filter ?? undefined}
        defaultPageFilter={FILTER_PAGE}
        filterMissing={filterMissing}
      />
      <SectionText
        sections={[...(entry.sections ?? []), ...(entry.delivery ?? [])]}
        locale={locale}
      />
      <SectionFAQ
        nameTranslations={`Hookah.Landings.${slug}`}
        params={params}
      />
    </>
  );
}

export async function hookahLandingMetadata(
  slug: string,
  { params, searchParams }: HookahLandingPageProps
) {
  const locale = getLocale(params);
  const { landing, entry } = await requireHookahLanding(locale, slug);
  const { title, description } = await listPageText(
    locale,
    searchParams,
    entry.Metadata
  );
  return {
    title,
    description,
    robots: await getListingRobots({
      locale,
      searchParams,
      category: Category.HOOKAH,
      landing: landing.filter
    }),
    alternates: buildAlternates(
      locale,
      `hookah/${slug}`,
      canonicalListPage(searchParams)
    ),
    openGraph: {
      title,
      description,
      siteName: entry.Metadata.title,
      type: "website",
      images: SITE_OPEN_GRAPH_IMAGES,
      url: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/hookah/${slug}`,
      locale: locale === "uk" ? "uk_UA" : "ru_UA"
    }
  };
}
