import { getTranslations } from "next-intl/server";

import { type ListSearchParams, canonicalListPage } from "@/lib/productList";
import { buildAlternates } from "@/utils/seo/alternates";

const BRAND_SUFFIX = " | Hookah Store";
const TITLE_LIMIT = 65;
// A cut ends on neither punctuation, a lowercase word of up to three letters
// that is not a unit after a number, nor a lone word after a dash or colon.
const CUT_TAIL = [
  /[\s—–:,;-]+$/u,
  /(?<!\d)\s\p{Ll}{1,3}$/u,
  /\s*[—–:]\s*\S+$/u
];
// A closing call to action like "— buy" would sit next to the page suffix.
const LONE_DASH_WORD = / [—–] \p{Ll}+$/u;

type ListText = { title: string; description: string };
type ListInput = ListText & { shortTitle?: string };

const appendWithinLimit = (text: string, suffix: string, limit: number) => {
  const available = limit - suffix.length;
  if (text.length <= available) return `${text}${suffix}`;

  const prefix = text.slice(0, available - 1);
  const boundary = prefix.lastIndexOf(" ");
  const trimmed =
    text[available - 1] === " " || boundary <= 0
      ? prefix
      : prefix.slice(0, boundary);
  let head = trimmed;
  for (let previous = ""; head !== previous; ) {
    previous = head;
    head = CUT_TAIL.reduce((text, tail) => text.replace(tail, ""), head);
  }
  return `${head}…${suffix}`;
};

// Page 1 and every filtered URL keep the base texts; only a clean page URL
// that is its own canonical gets the page number and drops the category texts.
export const isLaterListPage = (searchParams: ListSearchParams | undefined) =>
  canonicalListPage(searchParams) > 1;

export const listPageText = async (
  locale: "uk" | "ru",
  searchParams: ListSearchParams | undefined,
  { title: fullTitle, shortTitle, description }: ListInput
): Promise<ListText> => {
  const page = canonicalListPage(searchParams);
  if (page <= 1) return { title: fullTitle, description };
  const t = await getTranslations({ locale, namespace: "Pagination" });
  const suffix = t("pageSuffix", { page });
  const title =
    shortTitle && fullTitle.length + suffix.length + 1 > TITLE_LIMIT
      ? shortTitle
      : fullTitle;
  const branded = title.endsWith(BRAND_SUFFIX);
  const head = (branded ? title.slice(0, -BRAND_SUFFIX.length) : title).replace(
    LONE_DASH_WORD,
    ""
  );
  return {
    title: appendWithinLimit(
      head,
      ` ${suffix}${branded ? BRAND_SUFFIX : ""}`,
      TITLE_LIMIT
    ),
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
  if (canonicalListPage(searchParams) <= 1) {
    const t = await getTranslations({ locale, namespace });
    return {
      title: t("Metadata.title"),
      description: t("Metadata.description"),
      alternates
    };
  }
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
