import { getTranslations } from "next-intl/server";

import { type ListSearchParams, canonicalListPage } from "@/lib/productList";
import { buildAlternates } from "@/utils/seo/alternates";

const BRAND_SUFFIX = " | Hookah Store";

type ListText = { title: string; description: string };

const appendWithinLimit = (text: string, suffix: string, limit: number) => {
  const available = limit - suffix.length;
  if (text.length <= available) return `${text}${suffix}`;

  const prefix = text.slice(0, available - 1);
  const boundary = prefix.lastIndexOf(" ");
  const trimmed =
    text[available - 1] === " " || boundary <= 0
      ? prefix
      : prefix.slice(0, boundary);
  return `${trimmed.trimEnd()}…${suffix}`;
};

// Page 1 and every filtered URL keep the base texts; only a clean page URL
// that is its own canonical gets the page number.
export const listPageText = async (
  locale: "uk" | "ru",
  searchParams: ListSearchParams | undefined,
  { title, description }: ListText
): Promise<ListText> => {
  const page = canonicalListPage(searchParams);
  if (page <= 1) return { title, description };
  const t = await getTranslations({ locale, namespace: "Pagination" });
  const suffix = t("pageSuffix", { page });
  return {
    title: title.endsWith(BRAND_SUFFIX)
      ? appendWithinLimit(
          title.slice(0, -BRAND_SUFFIX.length),
          ` ${suffix}${BRAND_SUFFIX}`,
          65
        )
      : appendWithinLimit(title, ` ${suffix}`, 65),
    description: appendWithinLimit(description, ` ${suffix}`, 160)
  };
};

export const listPageHeading = async (
  locale: "uk" | "ru",
  searchParams: ListSearchParams | undefined,
  heading: string
): Promise<string> => {
  const page = canonicalListPage(searchParams);
  if (page <= 1) return heading;
  const t = await getTranslations({ locale, namespace: "Pagination" });
  return `${heading} ${t("pageSuffix", { page })}`;
};

interface PlainListInput {
  locale: "uk" | "ru";
  searchParams: ListSearchParams;
  path: string;
  namespace: string;
}

// Lists without their own metadata inherit the site title; a later page gets a
// title and description of its own.
export const plainListMetadata = async ({
  locale,
  searchParams,
  path,
  namespace
}: PlainListInput) => {
  const alternates = buildAlternates(
    locale,
    path,
    canonicalListPage(searchParams)
  );
  if (canonicalListPage(searchParams) <= 1) return { alternates };
  const [t, tSite] = await Promise.all([
    getTranslations({ locale, namespace }),
    getTranslations({ locale, namespace: "Metadata" })
  ]);
  const { title, description } = await listPageText(locale, searchParams, {
    title: `${t("title")}${BRAND_SUFFIX}`,
    description: tSite("description")
  });
  return { title, description, alternates };
};
