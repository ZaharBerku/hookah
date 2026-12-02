const MAX_LENGTH = 160;
const MIN_LENGTH = 100;

const isProse = (block: string) => !/^(#|[-*+] |\d+\. |>|\||```)/.test(block);

const stripInline = (text: string) =>
  text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|\*|_|`|~~)/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();

const truncate = (text: string, max: number) => {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > max / 2 ? cut.slice(0, lastSpace) : cut).replace(/[\s,;:.—-]+$/, "")}…`;
};

export const markdownSummary = (markdown?: string | null, max = MAX_LENGTH) => {
  if (!markdown) return "";
  let text = "";
  for (const block of markdown.split(/\n\s*\n/)) {
    const trimmed = block.trim();
    if (!trimmed || !isProse(trimmed)) continue;
    text = `${text} ${stripInline(trimmed)}`.trim();
    if (text.length >= MIN_LENGTH) break;
  }
  return truncate(text, max);
};

export const productMetaDescription = (
  product:
    | { descriptionMarkdown?: string | null; descriptions?: string | null }
    | undefined,
  fallback: string
) =>
  markdownSummary(product?.descriptionMarkdown) ||
  markdownSummary(product?.descriptions) ||
  fallback;
