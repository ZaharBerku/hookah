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

const MOVED_HOSE_SLUGS = new Set([
  "2183-shlang-silikonovij-bez-mundshtuku-leopard-bilij-z-korichnevim",
  "2184-shlang-silikonovij-bez-mundshtuku-liberty-riznokolorovij",
  "2185-shlang-silikonovij-bez-mundshtuku-yellow-strike-riznokolorovij",
  "2186-shlang-silikonovij-bez-mundshtuku-zebra-flow-bilij-z-chornim",
  "2187-shlang-silikonovij-bez-mundshtuku-black-marble-chornij-z-bilim",
  "2188-shlang-silikonovij-bez-mundshtuku-carnage-black-chornij-z-bilim",
  "2189-shlang-silikonovij-bez-mundshtuku-jolly-roger-chornij-z-bilim",
  "2190-shlang-silikonovij-bez-mundshtuku-manga-twist-riznokolorovij",
  "2191-shlang-silikonovij-bez-mundshtuku-urban-pop-riznokolorovij"
]);

const canonicalizeHoseLinks = (html: string, locale: "uk" | "ru") =>
  html.replace(
    /<a href="\/(uk|ru)\/accessory\/shlangi\/hookah-store\/([^"?#]+)/g,
    (link, linkLocale: string, slug: string) =>
      linkLocale === locale && MOVED_HOSE_SLUGS.has(slug)
        ? link.replace("/hookah-store/", "/2x2-hookah/")
        : link
  );

export const withDescriptionHtml = <
  Product extends { attributes?: Record<string, any> } | undefined
>(
  product: Product,
  locale: "uk" | "ru"
): Product => {
  if (!product?.attributes) return product;
  const markdownHtml = canonicalizeHoseLinks(
    markdownToHtml(product.attributes.descriptionMarkdown),
    locale
  );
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
