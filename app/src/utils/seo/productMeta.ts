import { calculeteAmountWithDiscount } from "@/utils/helpers/calculeteAmountWithDiscount";
import { isInStock } from "@/utils/helpers/stock";
import {
  markdownSummary,
  plainTextSummary,
  truncate
} from "@/utils/seo/productDescription";

export const PRODUCT_TITLE_LIMIT = 60;
export const PRODUCT_DESCRIPTION_LIMIT = 160;
const SUMMARY_LIMIT = 400;
const MIN_DETAILS_ROOM = 20;
const MIN_DETAILS_WORDS = 3;
const ADULT_GROUPS = new Set(["tobacco", "bong"]);

type TypePhrases = { [key: string]: string | { [slug: string]: string } };

export interface ProductSeoTexts {
  title: string;
  titleWithType: string;
  price: string;
  noPrice: string;
  outOfStock: string;
  unavailable: string;
  adult: string;
  details: string;
  types: TypePhrases;
}

export interface ProductSeoInput {
  name: string;
  price?: number | string | null;
  discount?: number | string | null;
  numberOf?: number | string | null;
  descriptionMarkdown?: string | null;
  descriptions?: string | null;
}

const fill = (template: string, values: Record<string, string>) =>
  template.replace(/\{(\w+)\}/g, (match, key: string) => values[key] ?? match);

export const cleanProductName = (name: string) =>
  name
    .replace(/\s+/g, " ")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .trim()
    .replace(/[\s.,;:—–-]+$/, "");

const words = (text: string) =>
  text.toLowerCase().match(/[\p{L}\p{N}'’]+/gu) ?? [];

const stem = (word: string) => word.slice(0, Math.min(5, word.length - 1));

// A type phrase repeats the name when any of its longer words shares a stem
// with a word of the name ("чашу" and "Чаша", "кальяну" and "кальян").
export const repeatsName = (name: string, phrase: string) => {
  const nameWords = words(name);
  return words(phrase)
    .filter((word) => word.length >= 4)
    .some((word) => nameWords.some((other) => other.startsWith(stem(word))));
};

export const productTypePhrase = (types: TypePhrases, path: string[]) => {
  const [group, type] = path;
  const entry = types[group];
  if (typeof entry === "string") return entry;
  return entry && typeof type === "string" ? entry[type] : undefined;
};

export const buildProductTitle = (
  texts: ProductSeoTexts,
  productName: string,
  type?: string
) => {
  const name = cleanProductName(productName);
  if (type && !repeatsName(name, type)) {
    const title = fill(texts.titleWithType, { name, type });
    if (title.length <= PRODUCT_TITLE_LIMIT) return title;
  }
  return fill(texts.title, { name });
};

const upperFirst = (text: string) =>
  text.charAt(0).toLocaleUpperCase() + text.slice(1);

const withoutLeadingName = (summary: string, names: string[]) => {
  const lower = summary.toLowerCase();
  for (const name of names) {
    if (!name || !lower.startsWith(name.toLowerCase())) continue;
    const rest = summary.slice(name.length).match(/^\s*[—–:,-]\s*(\S[\s\S]*)$/);
    if (rest) return upperFirst(rest[1]);
  }
  return summary;
};

const productDetails = (product: ProductSeoInput, name: string) => {
  const summary =
    markdownSummary(product.descriptionMarkdown, SUMMARY_LIMIT) ||
    plainTextSummary(product.descriptions, SUMMARY_LIMIT);
  return summary
    ? withoutLeadingName(summary.replace(/…$/, ""), [product.name.trim(), name])
    : "";
};

const effectivePrice = (product: ProductSeoInput) => {
  const price = Number(product.price);
  if (!Number.isFinite(price) || price <= 0) return null;
  return calculeteAmountWithDiscount(price, Number(product.discount) || 0);
};

export const buildProductDescription = (
  texts: ProductSeoTexts,
  product: ProductSeoInput,
  { adult = false }: { adult?: boolean } = {}
) => {
  const name = cleanProductName(product.name);
  const price = effectivePrice(product);
  const inStock = isInStock(product.numberOf);
  const offer =
    price === null
      ? fill(inStock ? texts.noPrice : texts.unavailable, { name })
      : fill(inStock ? texts.price : texts.outOfStock, {
          name,
          price: String(price)
        });
  const lead = adult ? `${offer} ${texts.adult}` : offer;
  const room = PRODUCT_DESCRIPTION_LIMIT - lead.length - 1;
  if (room < MIN_DETAILS_ROOM) return truncate(lead, PRODUCT_DESCRIPTION_LIMIT);
  const details = truncate(
    productDetails(product, name) || texts.details,
    room
  );
  return details.endsWith("…") && words(details).length < MIN_DETAILS_WORDS
    ? lead
    : `${lead} ${details}`;
};

export const buildProductMetaText = (
  texts: ProductSeoTexts,
  product: ProductSeoInput,
  path: string[]
) => ({
  title: buildProductTitle(
    texts,
    product.name,
    productTypePhrase(texts.types, path)
  ),
  description: buildProductDescription(texts, product, {
    adult: ADULT_GROUPS.has(path[0])
  })
});
