import { getMessages, getTranslations } from "next-intl/server";

import { isUnbranded } from "@/utils/catalog/unbranded";

export type BrandFaqItem = { title: string; subtitle: string };

export type BrandTexts = {
  title: string;
  heading?: string;
  paginated?: { title: string; heading: string };
  intro?: string[];
  sections?: { title?: string; paragraphs: string[]; items?: string[] }[];
  faq: BrandFaqItem[];
  description?: string;
  hasFaq: boolean;
  writtenTitle: boolean;
};

type MessageTree = { [key: string]: unknown };

const lookup = (tree: unknown, path: string): unknown =>
  path
    .split(".")
    .reduce<unknown>(
      (node, key) =>
        node !== null && typeof node === "object"
          ? (node as MessageTree)[key]
          : undefined,
      tree
    );

// Written texts need a title or a FAQ; hookah brands keep only the FAQ
// because their title comes from a template.
export function pickBrandTexts(
  messages: unknown,
  namespace: string
):
  | (Omit<BrandTexts, "hasFaq" | "title" | "writtenTitle"> & {
      title?: string;
    })
  | null {
  const title = lookup(messages, `${namespace}.Metadata.title`);
  const faq = lookup(messages, `${namespace}.faq`);
  if (typeof title !== "string" && !Array.isArray(faq)) return null;
  const description = lookup(messages, `${namespace}.Metadata.description`);
  const heading = lookup(messages, `${namespace}.heading`);
  const paginatedTitle = lookup(messages, `${namespace}.paginated.title`);
  const paginatedHeading = lookup(messages, `${namespace}.paginated.heading`);
  const intro = lookup(messages, `${namespace}.intro`);
  const sections = lookup(messages, `${namespace}.sections`);
  return {
    ...(typeof title === "string" && { title }),
    ...(typeof heading === "string" && { heading }),
    ...(typeof paginatedTitle === "string" &&
      typeof paginatedHeading === "string" && {
        paginated: { title: paginatedTitle, heading: paginatedHeading }
      }),
    ...(Array.isArray(intro) && { intro: intro as string[] }),
    ...(Array.isArray(sections) && {
      sections: sections as NonNullable<BrandTexts["sections"]>
    }),
    ...(typeof description === "string" && { description }),
    faq: Array.isArray(faq) ? (faq as BrandFaqItem[]) : []
  };
}

const sentenceCase = (text: string) =>
  text.charAt(0).toLocaleUpperCase() + text.slice(1).toLocaleLowerCase();

export const brandInContext = (
  context: string,
  brand: string,
  beforeWord: string
) => {
  const phrase = sentenceCase(context.trim());
  const at = ` ${phrase} `.indexOf(` ${beforeWord} `);
  return at < 1
    ? `${phrase} ${brand}`
    : `${phrase.slice(0, at - 1)} ${brand}${phrase.slice(at - 1)}`;
};

export async function brandHeadingInContext(
  locale: "uk" | "ru",
  brand: string,
  brandName: string,
  context: string | undefined
) {
  if (!context) return undefined;
  const [t, tUnbranded] = await Promise.all([
    getTranslations({ locale, namespace: "BrandFallback" }),
    getTranslations({ locale, namespace: "Unbranded" })
  ]);
  return brandInContext(
    context,
    isUnbranded(brand) ? tUnbranded("inline") : brandName,
    t("brandBefore")
  );
}

export async function getBrandTexts(
  locale: "uk" | "ru",
  namespace: string,
  brandName: string,
  context?: string
): Promise<BrandTexts> {
  const texts = pickBrandTexts(await getMessages({ locale }), namespace);
  if (texts?.title)
    return { ...texts, title: texts.title, hasFaq: true, writtenTitle: true };
  const t = await getTranslations({ locale, namespace: "BrandFallback" });
  const title = context
    ? t("titleIn", {
        context: brandInContext(context, brandName, t("brandBefore"))
      })
    : t("title", { name: brandName });
  return texts
    ? { ...texts, title, hasFaq: true, writtenTitle: false }
    : { title, faq: [], hasFaq: false, writtenTitle: false };
}
