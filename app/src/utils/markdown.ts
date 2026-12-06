import { micromark } from "micromark";
import { gfmTable, gfmTableHtml } from "micromark-extension-gfm-table";

import {
  escapeHtml,
  getDescriptionLinkTargets,
  linkDescriptionHtml
} from "@/utils/seo/descriptionLinks";

export const markdownToHtml = (markdown?: string | null) =>
  markdown ? micromark(markdown) : "";

export const plainTextToHtml = (text?: string | null) =>
  (text ?? "")
    .replace(/\r\n?/g, "\n")
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
    .map(
      (paragraph) =>
        `<p>${paragraph
          .split(/\s*\n\s*/)
          .map(escapeHtml)
          .join("<br />\n")}</p>`
    )
    .join("\n");

export const articleMarkdownToHtml = (markdown?: string | null) =>
  markdown
    ? micromark(markdown, {
        extensions: [gfmTable()],
        htmlExtensions: [gfmTableHtml()]
      })
        .replace(/<(\/?)h1>/g, "<$1h2>")
        .replace(/<table>/g, '<div class="article-table-scroll"><table>')
        .replace(/<\/table>/g, "</table></div>")
    : "";

export const withDescriptionHtml = <
  Product extends { attributes?: Record<string, any> } | undefined
>(
  product: Product,
  locale: "uk" | "ru"
): Product => {
  if (!product?.attributes) return product;
  const markdownHtml = markdownToHtml(product.attributes.descriptionMarkdown);
  const plainHtml = markdownHtml
    ? ""
    : plainTextToHtml(product.attributes.descriptions);
  const html = markdownHtml || plainHtml;
  return {
    ...product,
    attributes: {
      ...product.attributes,
      ...(plainHtml && { descriptions: null }),
      descriptionMarkdown: null,
      descriptionHtml: html
        ? linkDescriptionHtml(
            html,
            getDescriptionLinkTargets(locale, product.attributes)
          )
        : html
    }
  };
};
