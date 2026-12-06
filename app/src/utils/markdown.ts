import { micromark } from "micromark";
import { gfmTable, gfmTableHtml } from "micromark-extension-gfm-table";

import {
  getDescriptionLinkTargets,
  linkDescriptionHtml
} from "@/utils/seo/descriptionLinks";

export const markdownToHtml = (markdown?: string | null) =>
  markdown ? micromark(markdown) : "";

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
  locale?: "uk" | "ru"
): Product => {
  if (!product?.attributes) return product;
  const html = markdownToHtml(product.attributes.descriptionMarkdown);
  return {
    ...product,
    attributes: {
      ...product.attributes,
      descriptionMarkdown: null,
      descriptionHtml:
        html && locale
          ? linkDescriptionHtml(
              html,
              getDescriptionLinkTargets(locale, product.attributes)
            )
          : html
    }
  };
};
