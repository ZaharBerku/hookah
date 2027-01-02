import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { priceData } from "./category-prices.mjs";
import { appRequire, createLoader, src } from "./load-tsx.mjs";

export const React = appRequire("react");
const { createTranslator } = appRequire("next-intl");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const { micromark } = await import("micromark");

export const locales = ["uk", "ru"];
export const messages = Object.fromEntries(
  locales.map((locale) => [
    locale,
    JSON.parse(
      readFileSync(
        new URL(`../../messages/${locale}.json`, import.meta.url),
        "utf8"
      )
    )
  ])
);
export const base = (
  process.env.NEXT_PUBLIC_BASE_URL || "https://hookahstore.com.ua"
).replace(/\/+$/, "");

export const relation = (attributes) => ({ data: { attributes } });
export const collection = (rows) => ({
  data: rows.map((attributes) => ({ attributes }))
});
export const product = (name, category) => ({
  id: name,
  attributes: { name, category: relation({ name: category }) }
});
export const card = (slug, extra = {}) => ({
  slug,
  title: `Title ${slug}`,
  excerpt: `Excerpt ${slug}`,
  cover: null,
  category: "coal",
  publishedOn: "2026-11-20",
  updatedAt: "2026-11-26T12:00:00.000Z",
  localizations: [],
  ...extra
});
export const article = (slug, extra = {}) => ({
  ...card(slug),
  metaTitle: null,
  metaDescription: `Description ${slug}`,
  body: "Intro\n\n## Section\n\n<script>alert(1)</script>",
  brands: collection([]),
  products: { data: [] },
  faq: [],
  localizations: [],
  ...extra
});

const fullArticle = article("vybir-vuhillya", {
  metaTitle: "Meta title",
  body: "# Body heading\n\n## Section\n\n| Key | Value |\n| --- | --- |\n| A | B |\n\n<script>alert(1)</script>",
  cover: relation({
    url: "https://strapi-hookah-images.s3.us-east-1.amazonaws.com/cover.png",
    alternativeText: null,
    width: 1600,
    height: 900
  }),
  brands: collection([
    {
      name: "Cocobrico",
      slug: "cocobrico",
      categories: collection([{ name: "coal" }]),
      types: collection([
        { slugType: "kokosove", categories: collection([{ name: "coal" }]) }
      ])
    },
    {
      name: "Darkside",
      slug: "darkside",
      categories: collection([{ name: "tobacco" }]),
      types: collection([])
    }
  ]),
  products: {
    data: [
      product("Coal product", "coal"),
      product("Tobacco product", "tobacco")
    ]
  },
  faq: [{ question: "How long does coal burn?", answer: "About an hour." }],
  localizations: [{ locale: "ru", slug: "vybor-uglya" }]
});

export const defaultStrapi = {
  uk: [
    card("vybir-vuhillya", { publishedOn: "2026-11-20" }),
    card("rozpal-vuhillya", { publishedOn: "2026-11-25" }),
    card("dohlyad-za-kalyanom", { category: "hookah" })
  ],
  ru: [card("vybor-uglya")],
  details: {
    uk: {
      "vybir-vuhillya": fullArticle,
      "only-uk": article("only-uk")
    },
    ru: {
      "vybor-uglya": article("vybor-uglya", {
        localizations: [{ locale: "uk", slug: "vybir-vuhillya" }]
      })
    }
  }
};

export const setup = ({
  strapi = defaultStrapi,
  minPrice,
  fail = false,
  extra = {}
} = {}) => {
  const calls = [];
  const keys = [];
  const cache = new Map();
  const load = createLoader({
    "@/lib/server": {
      cachedCatalog: async (key, fetch) => {
        const id = JSON.stringify(key);
        keys.push(id);
        if (cache.has(id)) return cache.get(id);
        const result = await fetch();
        cache.set(id, result);
        return result;
      },
      fetchCatalogData: async (query, { locale, filters, page, pageSize }) => {
        const operation = query.definitions[0].name.value;
        if (operation === "GetCategoryMinPrice") return priceData(minPrice);
        const sitemap = operation === "GetArticleSitemap";
        calls.push([sitemap ? "sitemap" : "list", locale]);
        if (fail) throw new Error("Strapi is down");
        if (sitemap) {
          const rows = Object.values({
            ...Object.fromEntries(strapi[locale].map((row) => [row.slug, row])),
            ...strapi.details[locale]
          });
          return {
            articles: {
              data: rows.map(({ slug, localizations, updatedAt }) => ({
                attributes: { slug, localizations, updatedAt }
              })),
              meta: { pagination: { pageCount: 1, total: rows.length } }
            }
          };
        }
        const candidates = filters?.category
          ? strapi[locale]
              .filter(({ category }) => category === filters.category.eq)
              .sort(
                (a, b) =>
                  b.publishedOn.localeCompare(a.publishedOn) ||
                  a.slug.localeCompare(b.slug)
              )
          : strapi[locale];
        const rows = candidates.slice(0, pageSize);
        return {
          articles: {
            data: rows.map((attributes) => ({ attributes })),
            meta: { pagination: { pageCount: page, total: rows.length } }
          }
        };
      },
      getCachedQuery: async ({ params, variables }) => {
        if (!variables.slug) {
          return {
            data: { brands: { data: [] }, types: { data: [] } },
            loading: false
          };
        }
        calls.push(["detail", params.locale, variables.slug]);
        if (fail) throw new Error("Strapi is down");
        const row = strapi.details[params.locale]?.[variables.slug];
        return {
          data: { articles: { data: row ? [{ attributes: row }] : [] } }
        };
      }
    },
    "next-intl/server": {
      getMessages: async ({ locale }) => messages[locale],
      getTranslations: async ({ locale, namespace }) =>
        createTranslator({
          locale,
          messages: messages[locale],
          namespace,
          onError: (error) => {
            throw error;
          }
        }),
      unstable_setRequestLocale: () => {}
    },
    "@/utils/navigation": { locales },
    "@/componets/atoms/Icon": { Icon: () => null },
    micromark: { micromark },
    "next/image": {
      __esModule: true,
      default: ({ src, alt, priority }) =>
        React.createElement("img", {
          src,
          alt,
          "data-priority": priority ? "true" : undefined
        })
    },
    "@/componets/organisms/ProductList": {
      ProductList: ({ data, prioritizeImages }) =>
        React.createElement(
          "ul",
          {
            "data-products": "",
            "data-prioritize": String(prioritizeImages ?? true)
          },
          data.map(({ id, attributes }) =>
            React.createElement("li", { key: id }, attributes.name)
          )
        )
    },
    ...extra
  });
  return {
    calls,
    keys,
    index: load(resolve(src, "app/[locale]/blog/page.tsx")),
    detail: load(resolve(src, "app/[locale]/blog/[slug]/page.tsx")),
    load
  };
};

const expand = async (node) => {
  if (Array.isArray(node)) return Promise.all(node.map(expand));
  if (!React.isValidElement(node)) return node;
  if (typeof node.type === "function" && !node.type.prototype?.render) {
    const rendered = await expand(await node.type(node.props));
    return node.key === null
      ? rendered
      : React.createElement(React.Fragment, { key: node.key }, rendered);
  }
  const { children } = node.props;
  if (children === undefined) return node;
  const expanded = await expand(children);
  return Array.isArray(children)
    ? React.cloneElement(node, undefined, ...expanded)
    : React.cloneElement(node, undefined, expanded);
};
export const render = async (element) =>
  renderToStaticMarkup(await expand(await element));
export const jsonLd = (html) =>
  [
    ...html.matchAll(
      /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g
    )
  ].map((match) => JSON.parse(match[1]));
