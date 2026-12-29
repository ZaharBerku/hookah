import { parseFaqText } from "@/utils/faqText";

export type ArticleFaqInline =
  | { kind: "text"; text: string }
  | { kind: "link"; text: string; href: string };

export type ArticleFaqPart =
  | ArticleFaqInline
  | { kind: "strong"; parts: ArticleFaqInline[] };

const BOLD = /\*\*(?=\S)([^*\n]*?\S)\*\*/g;
const DOT_SEGMENT = /(?:^|\/)(?:\.|%2e){1,2}(?:[/?#]|$)/i;
const LINK_MARK = "\uFFFC";
// Link scanning is quadratic on malformed input, so longer answers stay plain.
export const ARTICLE_FAQ_MARKUP_LIMIT = 5000;

const isLocalePath = (href: string, locale: "uk" | "ru") =>
  new RegExp(`^/${locale}(?:[/?#]|$)`).test(href) && !DOT_SEGMENT.test(href);

const stripBold = (text: string) => text.replace(BOLD, "$1");

const mergeText = (parts: ArticleFaqInline[]) =>
  parts.reduce<ArticleFaqInline[]>((merged, part) => {
    if (!part.text) return merged;
    const last = merged.at(-1);
    if (last?.kind === "text" && part.kind === "text") {
      merged[merged.length - 1] = { kind: "text", text: last.text + part.text };
    } else {
      merged.push(part);
    }
    return merged;
  }, []);

const parseParagraph = (
  paragraph: ReturnType<typeof parseFaqText>[number],
  locale: "uk" | "ru"
): ArticleFaqPart[] => {
  // Each link takes one character of `flat`, so bold can pair around it.
  const links = new Map<number, ArticleFaqInline>();
  let flat = "";
  for (const part of paragraph) {
    if (typeof part === "string") {
      flat += part;
    } else if (isLocalePath(part.href, locale)) {
      links.set(flat.length, {
        kind: "link",
        text: stripBold(part.text),
        href: part.href
      });
      flat += LINK_MARK;
    } else {
      flat += stripBold(part.text);
    }
  }

  const inline = (from: number, to: number) => {
    const parts: ArticleFaqInline[] = [];
    let cursor = from;
    for (let index = from; index < to; index++) {
      const link = links.get(index);
      if (!link) continue;
      parts.push({ kind: "text", text: flat.slice(cursor, index) }, link);
      cursor = index + 1;
    }
    parts.push({ kind: "text", text: flat.slice(cursor, to) });
    return mergeText(parts);
  };

  const result: ArticleFaqPart[] = [];
  let cursor = 0;
  const bold = new RegExp(BOLD);
  let match: RegExpExecArray | null;
  while ((match = bold.exec(flat)) !== null) {
    const end = bold.lastIndex;
    result.push(...inline(cursor, match.index));
    result.push({ kind: "strong", parts: inline(match.index + 2, end - 2) });
    cursor = end;
  }
  result.push(...inline(cursor, flat.length));
  return result;
};

const partText = (part: ArticleFaqPart): string =>
  part.kind === "strong" ? part.parts.map(partText).join("") : part.text;

const plainParagraphs = (answer: string): ArticleFaqPart[][] =>
  answer.split(/\n{2,}/).map((text) => [{ kind: "text", text }]);

export const parseArticleFaqAnswer = (
  answer: string,
  locale: "uk" | "ru"
): ArticleFaqPart[][] =>
  (answer.length > ARTICLE_FAQ_MARKUP_LIMIT
    ? plainParagraphs(answer)
    : parseFaqText(answer, locale).map((paragraph) =>
        parseParagraph(paragraph, locale)
      )
  ).filter((paragraph) => paragraph.map(partText).join("").trim());

export const articleFaqPlainText = (
  answer: string,
  locale: "uk" | "ru"
): string =>
  parseArticleFaqAnswer(answer, locale)
    .map((paragraph) => paragraph.map(partText).join(""))
    .join("\n\n");
