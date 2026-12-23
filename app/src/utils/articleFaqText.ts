import { parseFaqText } from "@/utils/faqText";

export type ArticleFaqPart =
  | { kind: "text"; text: string }
  | { kind: "strong"; text: string }
  | { kind: "link"; text: string; href: string };

const BOLD = /\*\*(?=\S)([^*\n]*?\S)\*\*/g;

const isLocalePath = (href: string, locale: "uk" | "ru") =>
  new RegExp(`^/${locale}(?:[/?#]|$)`).test(href);

const stripBold = (text: string) => text.replace(BOLD, "$1");

const splitBold = (text: string): ArticleFaqPart[] =>
  text
    .split(BOLD)
    .map(
      (piece, index): ArticleFaqPart => ({
        kind: index % 2 ? "strong" : "text",
        text: piece
      })
    )
    .filter((part) => part.text);

const mergeText = (parts: ArticleFaqPart[]) =>
  parts.reduce<ArticleFaqPart[]>((merged, part) => {
    const last = merged.at(-1);
    if (last?.kind === "text" && part.kind === "text") {
      merged[merged.length - 1] = { kind: "text", text: last.text + part.text };
    } else {
      merged.push(part);
    }
    return merged;
  }, []);

export const parseArticleFaqAnswer = (
  answer: string,
  locale: "uk" | "ru"
): ArticleFaqPart[][] =>
  parseFaqText(answer, locale).map((paragraph) =>
    mergeText(
      paragraph.flatMap((part): ArticleFaqPart[] => {
        if (typeof part === "string") return splitBold(part);
        const text = stripBold(part.text);
        return isLocalePath(part.href, locale)
          ? [{ kind: "link", text, href: part.href }]
          : [{ kind: "text", text }];
      })
    )
  );

export const articleFaqPlainText = (answer: string): string =>
  parseArticleFaqAnswer(answer, "uk")
    .map((paragraph) => paragraph.map(({ text }) => text).join(""))
    .join("\n\n");
