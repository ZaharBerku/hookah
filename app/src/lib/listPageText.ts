import { getTranslations } from "next-intl/server";

import { type ListSearchParams, canonicalListPage } from "@/lib/productList";
import type { Locale } from "@/utils/helpers/requireLocale";
import { buildAlternates } from "@/utils/seo/alternates";
import {
  type BreadcrumbProps,
  getBreadcrumbProps
} from "@/utils/seo/breadcrumbs";

const BRAND_SUFFIX = " | Hookah Store";

type ListText = { title: string; description: string };
type LaterPageText = { heading?: string } | ListText;

const SELLING = /купи|купу|покупа|грн/iu;

// A later page repeats the page 1 heading unless it sells or names a price.
const laterPageName = (heading: string | undefined) =>
  heading && !SELLING.test(heading) ? heading : undefined;

export const isLaterListPage = (searchParams: ListSearchParams | undefined) =>
  canonicalListPage(searchParams) > 1;

const paginationTranslations = (locale: Locale) =>
  getTranslations({ locale, namespace: "Pagination" });

const paginatedHeading = (
  t: Awaited<ReturnType<typeof paginationTranslations>>,
  name: string,
  page: number
) => `${name} ${t("pageSuffix", { page })}`;

const paginatedListText = async (
  locale: Locale,
  name: string,
  page: number
): Promise<ListText> => {
  const t = await paginationTranslations(locale);
  return {
    title: `${paginatedHeading(t, name, page)}${BRAND_SUFFIX}`,
    description: t("pageDescription", { name, page })
  };
};

export const listPageText = async (
  locale: Locale,
  searchParams: ListSearchParams | undefined,
  { title, description }: ListText,
  segments: Parameters<typeof getBreadcrumbProps>[1],
  laterPage: LaterPageText = {}
): Promise<ListText> => {
  const page = canonicalListPage(searchParams);
  if (page <= 1) return { title, description };
  if ("title" in laterPage) {
    const t = await paginationTranslations(locale);
    const suffix = t("pageSuffix", { page });
    return {
      title: `${laterPage.title} ${suffix}${BRAND_SUFFIX}`,
      description: `${laterPage.description} ${suffix}`
    };
  }
  const name =
    laterPageName(laterPage.heading) ??
    (await getBreadcrumbProps(locale, segments)).items.at(-1)!.name;
  return paginatedListText(locale, name, page);
};

export const listPageHeading = async (
  locale: Locale,
  searchParams: ListSearchParams | undefined,
  heading: string,
  { items }: BreadcrumbProps,
  laterHeading?: string
): Promise<string> => {
  const page = canonicalListPage(searchParams);
  if (page <= 1) return heading;
  const t = await paginationTranslations(locale);
  return paginatedHeading(
    t,
    laterHeading ?? laterPageName(heading) ?? items.at(-1)!.name,
    page
  );
};

interface PlainListInput {
  locale: Locale;
  searchParams: ListSearchParams;
  path: string;
  namespace: string;
}

export const plainListMetadata = async ({
  locale,
  searchParams,
  path,
  namespace
}: PlainListInput) => {
  const page = canonicalListPage(searchParams);
  const alternates = buildAlternates(locale, path, page);
  const t = await getTranslations({ locale, namespace });
  const text =
    page <= 1
      ? { title: t("Metadata.title"), description: t("Metadata.description") }
      : await paginatedListText(locale, t("title"), page);
  return { ...text, alternates };
};
