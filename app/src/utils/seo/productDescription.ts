import { micromark } from "micromark";

const MAX_LENGTH = 160;
const MIN_LENGTH = 100;

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " "
};

const decodeEntities = (text: string) =>
  text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, code: string) => {
    if (code[0] !== "#") return ENTITIES[code.toLowerCase()] ?? entity;
    const point =
      code[1].toLowerCase() === "x"
        ? parseInt(code.slice(2), 16)
        : parseInt(code.slice(1), 10);
    return Number.isFinite(point) && point <= 0x10ffff
      ? String.fromCodePoint(point)
      : entity;
  });

const stripTags = (html: string) =>
  html.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]*>/g, "");

const htmlToText = (html: string) =>
  stripTags(decodeEntities(stripTags(html)))
    .replace(/\s+/g, " ")
    .trim();

const NESTED_BLOCK =
  /<(ul|ol|blockquote|table)\b[^>]*>(?:(?!<\1\b)[\s\S])*?<\/\1>/g;

const removeNestedBlocks = (html: string) => {
  let previous;
  do {
    previous = html;
    html = html.replace(NESTED_BLOCK, "");
  } while (html !== previous);
  return html;
};

const markdownParagraphs = (markdown: string) =>
  Array.from(
    removeNestedBlocks(micromark(markdown)).matchAll(/<p>([\s\S]*?)<\/p>/g),
    ([, html]) => htmlToText(html)
  ).filter(Boolean);

const plainParagraphs = (text: string) =>
  text
    .split(/\r?\n\s*\r?\n/)
    .map(htmlToText)
    .filter(Boolean);

export const truncate = (text: string, max: number) => {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(" ");
  const head = lastSpace > 0 ? cut.slice(0, lastSpace) : cut;
  return `${head.replace(/[\s,;:.—-]+$/, "")}…`;
};

const summarize = (paragraphs: string[], max: number, min: number) => {
  let text = "";
  for (const paragraph of paragraphs) {
    text = `${text} ${paragraph}`.trim();
    if (text.length >= min) break;
  }
  return truncate(text, max);
};

export const markdownSummary = (
  markdown?: string | null,
  max = MAX_LENGTH,
  min = MIN_LENGTH
) => (markdown ? summarize(markdownParagraphs(markdown), max, min) : "");

export const plainTextSummary = (
  text?: string | null,
  max = MAX_LENGTH,
  min = MIN_LENGTH
) => (text ? summarize(plainParagraphs(text), max, min) : "");

export const productOwnDescription = (product: {
  name: string;
  descriptionMarkdown?: string | null;
  descriptions?: string | null;
}) =>
  markdownSummary(product.descriptionMarkdown) ||
  plainTextSummary(product.descriptions) ||
  product.name;
