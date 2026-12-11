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
const MIN_DETAILS = 40;
const SENTENCE_SLACK = 20;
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
  danglingWords: string;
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
// with a word of the name, so an inflected form of the same noun counts.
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

const SENTENCE_END = /[.!?](?=\s+[\p{Lu}\p{N}«"]|$)/gu;
const LATIN = /[A-Za-z]/;
const NUMBER = /^\d+(?:[.,]\d+)?$/;

// The full name and the name without its leading Cyrillic type words,
// e.g. "Портативний кальян Replica Roam White" -> "Replica Roam White".
const nameForms = (rawName: string, name: string) => {
  const tokens = name.split(" ");
  const forms = [rawName.trim(), name];
  for (let i = 1; tokens.length - i >= 2; i++) {
    if (LATIN.test(tokens[i - 1]) || /\d/.test(tokens[i - 1])) break;
    const rest = tokens.slice(i).join(" ");
    if (LATIN.test(rest)) forms.push(rest);
  }
  return forms
    .filter(Boolean)
    .map((form) => form.toLocaleLowerCase())
    .sort((a, b) => b.length - a.length);
};

const isWordChar = (char: string) => /[\p{L}\p{N}]/u.test(char);

const mentions = (text: string, forms: string[]) => {
  const lower = text.toLocaleLowerCase();
  return forms.some((form) => {
    for (
      let at = lower.indexOf(form);
      at >= 0;
      at = lower.indexOf(form, at + 1)
    )
      if (
        !isWordChar(lower.charAt(at - 1)) &&
        !isWordChar(lower.charAt(at + form.length))
      )
        return true;
    return false;
  });
};

const withoutLeadingName = (summary: string, forms: string[]) => {
  const lower = summary.toLocaleLowerCase();
  for (const form of forms) {
    if (!lower.startsWith(form)) continue;
    if (isWordChar(summary.charAt(form.length))) continue;
    const rest = summary.slice(form.length).replace(/^[\s.!?,;:—–-]+/, "");
    return words(rest).length >= MIN_DETAILS_WORDS ? upperFirst(rest) : "";
  }
  return summary;
};

const sentences = (text: string) => {
  const list: string[] = [];
  let start = 0;
  for (const match of Array.from(text.matchAll(SENTENCE_END))) {
    const end = (match.index ?? 0) + 1;
    list.push(text.slice(start, end).trim());
    start = end;
  }
  const tail = text.slice(start).trim();
  return tail ? [...list, tail] : list;
};

const withoutNameRepeats = (details: string, forms: string[]) => {
  const list = sentences(details);
  if (list.length && mentions(list[0], forms)) list.shift();
  const repeat = list.findIndex((sentence) => mentions(sentence, forms));
  return (repeat < 0 ? list : list.slice(0, repeat)).join(" ");
};

const productDetails = (product: ProductSeoInput, name: string) => {
  const summary =
    markdownSummary(product.descriptionMarkdown, SUMMARY_LIMIT) ||
    plainTextSummary(product.descriptions, SUMMARY_LIMIT);
  if (!summary) return "";
  const forms = nameForms(product.name, name);
  return withoutNameRepeats(
    withoutLeadingName(summary.replace(/…$/, ""), forms),
    forms
  );
};

const isDangling = (
  token: string,
  previous: string | undefined,
  dangling: Set<string>
) => {
  const word = token.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+$/u, "");
  if (!/[\p{L}\p{N}]/u.test(word)) return true;
  if (/[\dA-Z]/.test(token)) return false;
  if (previous && NUMBER.test(previous)) return false;
  return Array.from(word).length <= 2 || dangling.has(word);
};

const unclosedAt = (text: string) => {
  const open: [string, number][] = [];
  const closing: Record<string, string> = { ")": "(", "»": "«" };
  Array.from(text).forEach((char, index) => {
    if (char === "(" || char === "«") open.push([char, index]);
    const opener = closing[char];
    if (!opener) return;
    const at = open.map(([value]) => value).lastIndexOf(opener);
    if (at >= 0) open.splice(at);
  });
  return open.length ? open[0][1] : -1;
};

const wordCut = (details: string, room: number, dangling: Set<string>) => {
  const all = details.split(" ");
  let tokens = details.slice(0, room - 1).split(" ");
  if (!/\s/.test(details.charAt(room - 1))) tokens.pop();
  for (;;) {
    while (tokens.length) {
      const last = tokens[tokens.length - 1];
      const next = all[tokens.length];
      const unitCut =
        NUMBER.test(last.replace(/[,;:]$/, "")) && !/^\p{Lu}/u.test(next ?? "");
      if (!unitCut && !isDangling(last, tokens[tokens.length - 2], dangling))
        break;
      tokens.pop();
    }
    const head = tokens.join(" ");
    const open = unclosedAt(head);
    if (open < 0) return head.replace(/[\s,;:—–(-]+$/, "");
    tokens = Array.from(head).slice(0, open).join("").trimEnd().split(" ");
  }
};

export const fitDetails = (
  details: string,
  room: number,
  dangling: Set<string>
) => {
  if (details.length <= room) return details;
  if (room < MIN_DETAILS) return "";
  let sentenceEnd = 0;
  for (const match of Array.from(details.matchAll(SENTENCE_END))) {
    const end = (match.index ?? 0) + 1;
    if (end > room) break;
    if (unclosedAt(details.slice(0, end)) < 0) sentenceEnd = end;
  }
  if (sentenceEnd >= Math.max(MIN_DETAILS, room - SENTENCE_SLACK))
    return details.slice(0, sentenceEnd);
  const head = wordCut(details, room, dangling);
  if (head.length >= MIN_DETAILS)
    return /[.!?]$/.test(head) ? head : `${head}…`;
  return sentenceEnd >= MIN_DETAILS ? details.slice(0, sentenceEnd) : "";
};

const effectivePrice = (product: ProductSeoInput) => {
  const price = Number(product.price);
  if (!Number.isFinite(price) || price <= 0) return null;
  const final = calculeteAmountWithDiscount(
    price,
    Number(product.discount) || 0
  );
  return final > 0 ? final : null;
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
  const notice = adult ? ` ${texts.adult}` : "";
  const offerRoom = PRODUCT_DESCRIPTION_LIMIT - notice.length;
  if (offer.length > offerRoom) return `${truncate(offer, offerRoom)}${notice}`;
  const lead = `${offer}${notice}`;
  const room = PRODUCT_DESCRIPTION_LIMIT - lead.length - 1;
  const dangling = new Set(texts.danglingWords.split(" "));
  const details =
    fitDetails(productDetails(product, name), room, dangling) ||
    fitDetails(texts.details, room, dangling);
  return details ? `${lead} ${details}` : lead;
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
