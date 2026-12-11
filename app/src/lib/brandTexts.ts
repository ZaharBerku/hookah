import { getMessages, getTranslations } from "next-intl/server";

export type BrandFaqItem = { title: string; subtitle: string };

export type BrandTexts = {
  title: string;
  heading?: string;
  faq: BrandFaqItem[];
  description?: string;
  hasFaq: boolean;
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

export function pickBrandTexts(
  messages: unknown,
  namespace: string
): Omit<BrandTexts, "hasFaq"> | null {
  const title = lookup(messages, `${namespace}.Metadata.title`);
  if (typeof title !== "string") return null;
  const faq = lookup(messages, `${namespace}.faq`);
  const description = lookup(messages, `${namespace}.Metadata.description`);
  const heading = lookup(messages, `${namespace}.heading`);
  return {
    title,
    ...(typeof heading === "string" && { heading }),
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

export async function getBrandTexts(
  locale: "uk" | "ru",
  namespace: string,
  brandName: string,
  context?: string
): Promise<BrandTexts> {
  const texts = pickBrandTexts(await getMessages({ locale }), namespace);
  if (texts) return { ...texts, hasFaq: true };
  const t = await getTranslations({ locale, namespace: "BrandFallback" });
  const title = context
    ? t("titleIn", {
        context: brandInContext(context, brandName, t("brandBefore"))
      })
    : t("title", { name: brandName });
  return { title, faq: [], hasFaq: false };
}
