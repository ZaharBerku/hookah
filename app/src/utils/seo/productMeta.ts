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
const MIN_FRESH_WORDS = 4;
const ADULT_GROUPS = new Set(["tobacco", "bong"]);

type TypePhrases = { [key: string]: string | { [slug: string]: string } };

export interface ProductSeoTexts {
  title: string;
  titleWithType: string;
  price: string;
  noPrice: string;
  outOfStock: string;
  unavailable: string;
  restockDelivery: string;
  adult: string;
  details: string;
  danglingWords: string;
  referringWords: string;
  demonstrativeWords: string;
  differencePhrases: string;
  additiveWords: string;
  productWords: string;
  connectiveWords: string;
  types: TypePhrases;
}

export interface ProductSeoInput {
  name: string;
  price?: number | string | null;
  discount?: number | string | null;
  numberOf?: number | string | null;
  descriptionMarkdown?: string | null;
  descriptions?: string | null;
  brand?: {
    data?: { attributes?: { name?: string | null } | null } | null;
  } | null;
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
  if (type && !/^\p{Script=Cyrillic}/u.test(name) && !repeatsName(name, type)) {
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
const QUOTE = /[«»"“”„]/;
const MEASURE_TAIL = /,?\s+\d+(?:[.,]\d+)? \p{Script=Cyrillic}{1,3}\.?$/u;

// Lower case without quotes and with one space between a number and its
// unit, so "1kg" matches "1 kg". `at` maps each character back to the source.
const normalize = (text: string) => {
  let value = "";
  const at: number[] = [];
  const push = (char: string, index: number) => {
    value += char;
    at.push(index);
  };
  for (let index = 0; index < text.length; index++) {
    const char = text.charAt(index).toLocaleLowerCase();
    const last = value.charAt(value.length - 1);
    if (QUOTE.test(char)) continue;
    if (/\s/.test(char)) {
      if (value && last !== " " && last !== "(") push(" ", index);
      continue;
    }
    if (char === ")" && last === " ") {
      value = value.slice(0, -1);
      at.pop();
    }
    if (/\p{L}/u.test(char) && /\d/.test(last)) push(" ", index);
    push(char, index);
  }
  if (value.endsWith(" ")) {
    value = value.slice(0, -1);
    at.pop();
  }
  return { value, at };
};

const withoutTypeWords = (form: string) => {
  const list: string[] = [];
  const tokens = form.split(" ");
  for (let i = 1; tokens.length - i >= 2; i++) {
    if (LATIN.test(tokens[i - 1]) || /\d/.test(tokens[i - 1])) break;
    list.push(tokens.slice(i).join(" "));
  }
  return list;
};

const shorterForms = (form: string, brand: string) => {
  const list = withoutTypeWords(form);
  const measured = form.replace(MEASURE_TAIL, "");
  if (measured !== form) list.push(measured);
  if (brand && form.startsWith(`${brand} `))
    list.push(form.slice(brand.length + 1));
  const unbracketed = form.replace(/ \([^()]*\)$/, "");
  if (unbracketed !== form) list.push(unbracketed);
  return list;
};

const byLength = (forms: Iterable<string>) =>
  Array.from(forms).sort((a, b) => b.length - a.length);

const hasName = (form: string) =>
  LATIN.test(form) && form.split(" ").length >= 2;

// The full forms are the name as written or cleaned, with or without its
// leading type words; the short ones also drop a trailing weight, the
// brand or a closing bracket, so they can name just a flavour or model.
const nameForms = (product: ProductSeoInput, name: string) => {
  const brand = normalize(product.brand?.data?.attributes?.name ?? "").value;
  const written = [product.name, name]
    .map((form) => normalize(form).value)
    .filter(Boolean);
  const full = new Set([
    ...written,
    ...written.flatMap(withoutTypeWords).filter(hasName)
  ]);
  const short = new Set(full);
  const queue = Array.from(full);
  while (queue.length) {
    for (const form of shorterForms(queue.shift() ?? "", brand)) {
      if (short.has(form) || !hasName(form)) continue;
      short.add(form);
      queue.push(form);
    }
  }
  return { full: byLength(full), short: byLength(short) };
};

const isWordChar = (char: string) => /[\p{L}\p{N}]/u.test(char);

const formAt = (value: string, form: string, at: number) =>
  !isWordChar(value.charAt(at - 1)) &&
  !isWordChar(value.charAt(at + form.length));

const mentions = (text: string, forms: string[]) => {
  const { value } = normalize(text);
  return forms.some((form) => {
    for (
      let at = value.indexOf(form);
      at >= 0;
      at = value.indexOf(form, at + 1)
    )
      if (formAt(value, form, at)) return true;
    return false;
  });
};

const SEPARATED = /^[\s»"”)]*[—–:.,-]/;
const afterSeparator = (rest: string) =>
  upperFirst(rest.replace(/^[\s»"”).!?,;:—–-]+/, ""));

// A name followed by a separator is cut off; a name that is the subject of
// its sentence takes the whole sentence with it. The first words of the name
// are cut off only before a separator.
const withoutLeadingName = (summary: string, forms: string[]) => {
  const { value, at } = normalize(summary);
  const restAfter = (form: string) => summary.slice(at[form.length - 1] + 1);
  const startsWith = (form: string) =>
    value.startsWith(form) && formAt(value, form, 0);
  const form = forms.find(startsWith);
  if (form) {
    const rest = restAfter(form);
    return SEPARATED.test(rest)
      ? { text: afterSeparator(rest), dropped: false }
      : { text: sentences(summary).slice(1).join(" "), dropped: true };
  }
  const tokens = forms[0]?.split(" ") ?? [];
  for (let size = tokens.length - 1; size >= 3; size--) {
    const prefix = tokens.slice(0, size).join(" ");
    if (!LATIN.test(prefix) || !startsWith(prefix)) continue;
    const rest = restAfter(prefix);
    if (SEPARATED.test(rest))
      return { text: afterSeparator(rest), dropped: false };
  }
  return { text: summary, dropped: false };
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

// Words of the details that the name does not already say.
const freshWords = (details: string, name: string, dangling: Set<string>) => {
  const known = new Set(words(normalize(name).value));
  return words(normalize(details).value).filter(
    (word) =>
      !known.has(word) && !dangling.has(word) && Array.from(word).length > 1
  ).length;
};

const productDetails = (
  product: ProductSeoInput,
  name: string,
  dangling: Set<string>
) => {
  const summary =
    markdownSummary(
      product.descriptionMarkdown,
      SUMMARY_LIMIT,
      SUMMARY_LIMIT
    ) || plainTextSummary(product.descriptions, SUMMARY_LIMIT, SUMMARY_LIMIT);
  if (!summary) return { list: [], passedOver: false };
  const { full, short } = nameForms(product, name);
  const lead = withoutLeadingName(summary.replace(/…$/, ""), short);
  const list = sentences(lead.text);
  if (summary.endsWith("…") && list.length) {
    const last = list[list.length - 1];
    list[list.length - 1] = /[.!?]$/.test(last)
      ? `${last}…`
      : `${wordCut(`${last} `, last.length + 1, dangling) || last}…`;
  }
  let passedOver = lead.dropped;
  const [first] = list;
  if (
    first &&
    (mentions(first, full) ||
      (mentions(first, short) &&
        freshWords(first, product.name, dangling) < MIN_FRESH_WORDS))
  ) {
    list.shift();
    passedOver = true;
  }
  const repeat = list.findIndex((sentence) => mentions(sentence, full));
  return { list: repeat < 0 ? list : list.slice(0, repeat), passedOver };
};

const REFERENCE_WINDOW = 5;
const OPENING_NOUN_REACH = 3;

interface PointingWords {
  referring: Set<string>;
  demonstrative: Set<string>;
  difference: string[];
  additive: Set<string>;
  product: string[];
  connective: Set<string>;
}

// A demonstrative right after a dash is the copula of a definition
// ("X — this is Y") and points at nothing.
const sentenceWords = (sentence: string) =>
  Array.from(sentence.matchAll(/([—–-]\s*)?([\p{L}\p{N}'’]+)/gu)).map(
    ([, dash, word]) => ({ word: word.toLowerCase(), copula: !!dash })
  );

// A strict opening shares nothing with the sentence before it. A relaxed one
// may also say "also" after its first word, and may use a demonstrative that
// is followed by the product's own noun (up to three words on when it is the
// first word), because the offer has just named the product.
const pointsBack = (
  sentence: string,
  name: string,
  pointing: PointingWords,
  relaxed: boolean
) => {
  const all = sentenceWords(sentence);
  const opening = all.slice(0, REFERENCE_WINDOW);
  if (opening.length && pointing.connective.has(opening[0].word)) return true;
  const phrase = ` ${opening.map(({ word }) => word).join(" ")} `;
  if (pointing.difference.some((entry) => phrase.includes(` ${entry} `)))
    return true;
  const namesProduct = (index: number) =>
    all
      .slice(index + 1, index + 1 + (index === 0 ? OPENING_NOUN_REACH : 1))
      .some(
        (next) =>
          pointing.product.some((stem) => next.word.startsWith(stem)) ||
          repeatsName(name, next.word)
      );
  return opening.some(({ word, copula }, index) => {
    if (pointing.referring.has(word)) return true;
    if (pointing.additive.has(word)) return !relaxed || index === 0;
    if (!pointing.demonstrative.has(word) || copula) return false;
    return !relaxed || !namesProduct(index);
  });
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
    const dash = head.search(/ [—–] \S+$/u);
    if (open < 0 && dash < 0) return head.replace(/[\s,;:—–(-]+$/, "");
    const end = open < 0 ? dash : open;
    tokens = Array.from(head).slice(0, end).join("").trimEnd().split(" ");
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
  const dangling = new Set(texts.danglingWords.split(" "));
  const { list: own, passedOver } = productDetails(product, name, dangling);
  const list = (words: string) => new Set(words.split(" "));
  const pointing = {
    referring: list(texts.referringWords),
    demonstrative: list(texts.demonstrativeWords),
    difference: texts.differencePhrases.split(","),
    additive: list(texts.additiveWords),
    product: texts.productWords.split(" "),
    connective: list(texts.connectiveWords)
  };
  const standsAlone = (start: number, relaxed: boolean) =>
    (start === 0 && !passedOver) ||
    !pointsBack(own[start], product.name, pointing, relaxed);
  const describe = (lead: string) => {
    const room = PRODUCT_DESCRIPTION_LIMIT - lead.length - 1;
    const fit = (relaxed: boolean) =>
      own
        .map((_, start) =>
          standsAlone(start, relaxed)
            ? fitDetails(own.slice(start).join(" "), room, dangling)
            : ""
        )
        .find(
          (text) =>
            text && freshWords(text, product.name, dangling) >= MIN_FRESH_WORDS
        );
    const fitted = fit(false) ?? fit(true);
    const details = fitted ?? fitDetails(texts.details, room, dangling);
    return {
      own: Boolean(fitted),
      text: details ? `${lead} ${details}` : lead
    };
  };
  const plain = describe(`${offer}${notice}`);
  const restock = `${offer} ${texts.restockDelivery}`;
  if (inStock || plain.own || restock.length > offerRoom) return plain.text;
  return describe(`${restock}${notice}`).text;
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
