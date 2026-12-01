import { getMessages, getTranslations } from "next-intl/server";

export type BrandFaqItem = { title: string; subtitle: string };

export type BrandTexts = {
  title: string;
  faq: BrandFaqItem[];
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
): { title: string; faq: BrandFaqItem[] } | null {
  const title = lookup(messages, `${namespace}.Metadata.title`);
  if (typeof title !== "string") return null;
  const faq = lookup(messages, `${namespace}.faq`);
  return { title, faq: Array.isArray(faq) ? (faq as BrandFaqItem[]) : [] };
}

export async function getBrandTexts(
  locale: "uk" | "ru",
  namespace: string,
  brandName: string
): Promise<BrandTexts> {
  const texts = pickBrandTexts(await getMessages({ locale }), namespace);
  if (texts) return { ...texts, hasFaq: true };
  const t = await getTranslations({ locale, namespace: "BrandFallback" });
  return { title: t("title", { name: brandName }), faq: [], hasFaq: false };
}
