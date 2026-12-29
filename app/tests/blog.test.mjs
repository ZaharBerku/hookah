import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";
import { isNotFound } from "./support/next-store.mjs";

const React = appRequire("react");
const { createTranslator } = appRequire("next-intl");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const { micromark } = await import("micromark");

const locales = ["uk", "ru"];
const messages = Object.fromEntries(
  locales.map((locale) => [
    locale,
    JSON.parse(
      readFileSync(
        new URL(`../messages/${locale}.json`, import.meta.url),
        "utf8"
      )
    )
  ])
);
const base = (
  process.env.NEXT_PUBLIC_BASE_URL || "https://hookahstore.com.ua"
).replace(/\/+$/, "");

const relation = (attributes) => ({ data: { attributes } });
const collection = (rows) => ({
  data: rows.map((attributes) => ({ attributes }))
});
const product = (name, category) => ({
  id: name,
  attributes: { name, category: relation({ name: category }) }
});
const card = (slug, extra = {}) => ({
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
const article = (slug, extra = {}) => ({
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

const defaultStrapi = {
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

const setup = ({ strapi = defaultStrapi, fail = false, extra = {} } = {}) => {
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
        const sitemap = query.definitions[0].name.value === "GetArticleSitemap";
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
const render = async (element) =>
  renderToStaticMarkup(await expand(await element));
const jsonLd = (html) =>
  [
    ...html.matchAll(
      /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g
    )
  ].map((match) => JSON.parse(match[1]));

test("blog routes are static and have no params to prerender at build", () => {
  const { index, detail, calls } = setup();
  for (const page of [index, detail]) {
    assert.equal(page.dynamic, "force-static");
    assert.equal(page.revalidate, false);
    assert.deepEqual(page.generateStaticParams(), []);
  }
  assert.equal(calls.length, 0);
});

test("the blog index lists cards with breadcrumbs and hreflang for filled locales", async () => {
  const { index } = setup();
  const args = { params: { locale: "uk" } };
  const html = await render(index.default(args));
  const copy = messages.uk.Blog;

  assert.equal((html.match(/<h1\b/g) || []).length, 1);
  assert.ok(html.includes(copy.title));
  assert.equal(
    html.match(/<p class="text-base leading-relaxed">([\s\S]*?)<\/p>/)[1],
    copy.intro.replace(
      /\[([^\]]+)\]\(([^)]+)\)/g,
      '<a class="text-primary-text underline" href="$2">$1</a>'
    )
  );
  for (const slug of ["vybir-vuhillya", "rozpal-vuhillya"]) {
    assert.ok(html.includes(`href="/uk/blog/${slug}"`), slug);
    assert.ok(html.includes(`Excerpt ${slug}`));
  }
  assert.ok(html.includes('dateTime="2026-11-20"'));
  assert.ok(html.includes("20 листопада 2026"));
  assert.doesNotMatch(html, /<img/);
  const [breadcrumbs] = jsonLd(html);
  assert.equal(breadcrumbs["@type"], "BreadcrumbList");
  assert.deepEqual(
    breadcrumbs.itemListElement.map(({ item }) => item),
    [`${base}/uk`, `${base}/uk/blog`]
  );

  const metadata = await index.generateMetadata(args);
  assert.equal(metadata.title, copy.metaTitle);
  assert.equal(metadata.robots, undefined);
  assert.deepEqual(metadata.alternates, {
    canonical: `${base}/uk/blog`,
    languages: {
      uk: `${base}/uk/blog`,
      ru: `${base}/ru/blog`,
      "x-default": `${base}/uk/blog`
    }
  });
});

test("an empty blog says so, is noindex and has no hreflang to it or from a sibling", async () => {
  const { index } = setup({
    strapi: { ...defaultStrapi, ru: [] }
  });
  const ru = { params: { locale: "ru" } };
  const html = await render(index.default(ru));
  assert.ok(html.includes(messages.ru.Blog.empty));
  assert.doesNotMatch(html, /\/ru\/blog\//);
  const metadata = await index.generateMetadata(ru);
  assert.deepEqual(metadata.robots, { index: false, follow: true });
  assert.deepEqual(metadata.alternates, { canonical: `${base}/ru/blog` });

  const uk = await index.generateMetadata({ params: { locale: "uk" } });
  assert.equal(uk.robots, undefined);
  assert.deepEqual(uk.alternates.languages, {
    uk: `${base}/uk/blog`,
    "x-default": `${base}/uk/blog`
  });
});

test("an only-Russian blog points x-default at the Russian index", async () => {
  const { index } = setup({ strapi: { ...defaultStrapi, uk: [] } });
  const metadata = await index.generateMetadata({ params: { locale: "ru" } });
  assert.deepEqual(metadata.alternates.languages, {
    ru: `${base}/ru/blog`,
    "x-default": `${base}/ru/blog`
  });
});

test("an article renders title, cover, safe body, products without tobacco, brands, FAQ and related", async () => {
  const { detail } = setup();
  const html = await render(
    detail.default({ params: { locale: "uk", slug: "vybir-vuhillya" } })
  );

  assert.equal((html.match(/<h1\b/g) || []).length, 1);
  assert.match(html, /<h1[^>]*>Title vybir-vuhillya<\/h1>/);
  assert.match(
    html,
    /<img src="https:\/\/d2l5za98n7intq.cloudfront.net\/cover.png" srcSet="https:\/\/d2l5za98n7intq.cloudfront.net\/cover.png 1600w" sizes="[^"]+" alt="Title vybir-vuhillya" width="1600" height="900" fetchPriority="high"/
  );
  assert.ok(html.includes('class="markdown article"'));
  assert.ok(html.includes("<h2>Section</h2>"));
  assert.ok(html.includes("<h2>Body heading</h2>"));
  assert.match(
    html,
    /<div class="article-table-scroll"><table>[\s\S]*?<\/table><\/div>/
  );
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.match(html, /data-prioritize="false"/);
  assert.doesNotMatch(html, /<script>alert/);
  assert.ok(html.includes("Coal product"));
  assert.ok(!html.includes("Tobacco product"));
  assert.ok(html.includes('href="/uk/coal/kokosove/cocobrico"'));
  assert.ok(!html.includes("darkside"));
  assert.ok(html.includes("How long does coal burn?"));
  assert.ok(html.includes('href="/uk/blog/rozpal-vuhillya"'));
  assert.ok(!html.includes('href="/uk/blog/dohlyad-za-kalyanom"'));
  assert.ok(html.includes(messages.uk.Blog.products));

  const types = jsonLd(html).map((data) => data["@type"]);
  assert.deepEqual(types.sort(), ["BlogPosting", "BreadcrumbList", "FAQPage"]);
  const [breadcrumbs] = jsonLd(html).filter(
    (data) => data["@type"] === "BreadcrumbList"
  );
  assert.deepEqual(
    breadcrumbs.itemListElement.map(({ name }) => name),
    [
      messages.uk.Breadcrumb.home,
      messages.uk.Blog.title,
      "Title vybir-vuhillya"
    ]
  );
});

test("an article without cover, FAQ or products renders no empty blocks", async () => {
  const { detail } = setup();
  const html = await render(
    detail.default({ params: { locale: "uk", slug: "only-uk" } })
  );
  assert.doesNotMatch(html, /<img/);
  assert.doesNotMatch(html, /data-products/);
  assert.ok(!html.includes(messages.uk.Blog.faq));
  assert.deepEqual(
    jsonLd(html)
      .map((data) => data["@type"])
      .sort(),
    ["BlogPosting", "BreadcrumbList"]
  );
});

test("article metadata uses meta fields, the cover and real sibling hreflang", async () => {
  const { detail } = setup();
  const metadata = await detail.generateMetadata({
    params: { locale: "uk", slug: "vybir-vuhillya" }
  });
  assert.equal(metadata.title, "Meta title");
  assert.equal(metadata.description, "Description vybir-vuhillya");
  assert.equal(metadata.openGraph.type, "article");
  assert.deepEqual(metadata.openGraph.images, [
    {
      url: "https://d2l5za98n7intq.cloudfront.net/cover.png",
      alt: "Title vybir-vuhillya",
      width: 1600,
      height: 900
    }
  ]);
  assert.deepEqual(metadata.alternates, {
    canonical: `${base}/uk/blog/vybir-vuhillya`,
    languages: {
      uk: `${base}/uk/blog/vybir-vuhillya`,
      ru: `${base}/ru/blog/vybor-uglya`,
      "x-default": `${base}/uk/blog/vybir-vuhillya`
    }
  });
});

test("article metadata without a Russian sibling has no ru hreflang and falls back to the site share image", async () => {
  const { detail } = setup();
  const metadata = await detail.generateMetadata({
    params: { locale: "uk", slug: "only-uk" }
  });
  assert.equal(metadata.title, "Title only-uk");
  assert.deepEqual(metadata.alternates.languages, {
    uk: `${base}/uk/blog/only-uk`,
    "x-default": `${base}/uk/blog/only-uk`
  });
  assert.equal(
    metadata.openGraph.images[0].url.split("/").at(-1),
    "og-image.png"
  );
});

test("the article page 404s for a missing slug without reading details, the card list or the other locale", async () => {
  for (const [locale, slug] of [
    ["ru", "vybir-vuhillya"],
    ["uk", "vybor-uglya"],
    ["ru", "only-uk"],
    ["uk", "unknown"]
  ]) {
    const { detail, calls } = setup();
    const args = { params: { locale, slug } };
    await assert.rejects(detail.default(args), isNotFound, `${locale}/${slug}`);
    await assert.rejects(detail.generateMetadata(args), isNotFound);
    assert.deepEqual(calls, [["sitemap", locale]], `${locale}/${slug}`);
  }
  const { detail, calls } = setup();
  const args = { params: { locale: "uk", slug: "Not-A-Slug" } };
  await assert.rejects(detail.default(args), isNotFound);
  await assert.rejects(detail.generateMetadata(args), isNotFound);
  assert.deepEqual(calls, []);
});

test("a found article reads the list for related articles only after the article", async () => {
  const { detail, calls } = setup();
  await detail.default({ params: { locale: "uk", slug: "vybir-vuhillya" } });
  assert.deepEqual(calls, [
    ["sitemap", "uk"],
    ["detail", "uk", "vybir-vuhillya"],
    ["list", "uk"]
  ]);
});

test("the redirect lookup finds the translation, the blog index or nothing", async () => {
  const { load } = setup();
  const { findArticleRedirect } = load(resolve(src, "lib/articles.ts"));
  assert.equal(
    await findArticleRedirect("ru", "vybir-vuhillya"),
    "/ru/blog/vybor-uglya"
  );
  assert.equal(
    await findArticleRedirect("uk", "vybor-uglya"),
    "/uk/blog/vybir-vuhillya"
  );
  assert.equal(await findArticleRedirect("ru", "only-uk"), "/ru/blog");
  assert.equal(await findArticleRedirect("uk", "vybir-vuhillya"), null);
  assert.equal(await findArticleRedirect("uk", "unknown"), null);
  assert.equal(await findArticleRedirect("uk", "Not-A-Slug"), null);
});

test("a Strapi error in the redirect lookup is not turned into a missing article", async () => {
  const { load } = setup({ fail: true });
  const { findArticleRedirect } = load(resolve(src, "lib/articles.ts"));
  await assert.rejects(
    findArticleRedirect("ru", "vybir-vuhillya"),
    /Strapi is down/
  );
});

test("a Strapi error on the article page is not turned into a 404", async () => {
  const { detail } = setup({ fail: true });
  const args = { params: { locale: "uk", slug: "vybir-vuhillya" } };
  await assert.rejects(detail.default(args), /Strapi is down/);
  await assert.rejects(detail.generateMetadata(args), /Strapi is down/);
});

test("unknown locales 404 on the index and the article", async () => {
  const { index, detail, calls } = setup();
  for (const locale of ["en", "de"]) {
    await assert.rejects(index.default({ params: { locale } }), isNotFound);
    await assert.rejects(
      index.generateMetadata({ params: { locale } }),
      isNotFound
    );
    const args = { params: { locale, slug: "vybir-vuhillya" } };
    await assert.rejects(detail.default(args), isNotFound);
    await assert.rejects(detail.generateMetadata(args), isNotFound);
  }
  assert.equal(calls.length, 0);
});

test("the sitemap lists the blog and its articles and rejects an incomplete replacement", async () => {
  const sitemap = (fail) =>
    setup({
      fail,
      extra: {
        "@/lib/sitemapSnapshot": { readSitemap: (load) => load() },
        "@/lib/catalogProducts": {
          fetchSitemapProducts: async () => ({ uk: [], ru: [] })
        }
      }
    })
      .load(resolve(src, "app/sitemapEntries.ts"))
      .default();

  const urls = (await sitemap(false)).map(({ url }) => url);
  for (const path of [
    "uk/blog",
    "ru/blog",
    "uk/blog/vybir-vuhillya",
    "uk/blog/rozpal-vuhillya",
    "ru/blog/vybor-uglya"
  ]) {
    assert.equal(
      urls.filter((url) => url === `${base}/${path}`).length,
      1,
      path
    );
  }
  assert.ok(urls.includes(`${base}/uk/returns`));

  await assert.rejects(sitemap(true), /Strapi is down/);
});

test("Blog copy is server-only", () => {
  const { pickClientMessages } = createLoader({})(
    resolve(src, "lib/clientMessages.ts")
  );
  for (const locale of locales) {
    assert.ok(messages[locale].Blog.title);
    assert.equal(pickClientMessages(messages[locale]).Blog, undefined);
  }
});

const categorySetup = (options = {}) =>
  setup({
    ...options,
    extra: {
      "@/componets/pages/ProductsPage": {
        ProductsPage: () => React.createElement("div", { "data-catalog": "" })
      },
      "@/componets/organisms/SectionFAQ": {
        SectionFAQ: () => React.createElement("section", { "data-faq": "" })
      },
      "@/componets/organisms/SectionText": {
        SectionText: () => React.createElement("section", { "data-text": "" })
      },
      "@/lib/productList": {
        canonicalListPage: () => 1,
        getInitialProductList: async () => ({ products: [] })
      },
      "@/lib/listingFilter": { listingFilter: async () => ({}) }
    }
  });

const renderCategory = ({ load }, category, locale = "uk") => {
  const page = load(resolve(src, `app/[locale]/${category}/page.tsx`));
  assert.equal(page.dynamic, "force-dynamic");
  return render(page.default({ params: { locale }, searchParams: {} }));
};

test("category pages show up to three newest articles in the matching locale and category before FAQ", async () => {
  const categories = ["hookah", "coal", "accessory"];
  const rows = categories.flatMap((category) =>
    [1, 4, 2, 3].map((day) =>
      card(`${category}-${day}`, { category, publishedOn: `2026-11-0${day}` })
    )
  );
  const state = categorySetup({
    strapi: { ...defaultStrapi, ru: rows, uk: [] }
  });
  for (const category of categories) {
    const html = await renderCategory(state, category, "ru");
    const links = [...html.matchAll(/href="\/ru\/blog\/([^"]+)"/g)].map(
      ([, slug]) => slug
    );
    assert.deepEqual(links, [
      `${category}-4`,
      `${category}-3`,
      `${category}-2`
    ]);
    assert.ok(html.includes("Полезные статьи"));
    assert.ok(html.indexOf("data-catalog") < html.indexOf("Полезные статьи"));
    assert.ok(html.indexOf("Полезные статьи") < html.indexOf("data-faq"));
  }
});

test("category pages with no matching articles render only their catalog and FAQ", async () => {
  const state = categorySetup({
    strapi: { ...defaultStrapi, uk: [card("general", { category: "general" })] }
  });
  for (const category of ["hookah", "coal", "accessory"]) {
    const html = await renderCategory(state, category);
    assert.match(html, /data-catalog/);
    assert.match(html, /data-faq/);
    assert.doesNotMatch(html, /href="\/uk\/blog\/|Корисні статті/);
  }
});

test("an article list failure leaves the category pages unchanged from an empty list", async (t) => {
  const empty = categorySetup({ strapi: { ...defaultStrapi, uk: [] } });
  const failing = categorySetup({ fail: true });
  const error = t.mock.method(console, "error", () => {});
  for (const category of ["hookah", "coal", "accessory"]) {
    assert.equal(
      await renderCategory(failing, category),
      await renderCategory(empty, category)
    );
  }
  assert.equal(error.mock.callCount(), 3);
});

test("the tobacco category does not request or render articles", async () => {
  const state = categorySetup({
    strapi: { ...defaultStrapi, uk: [card("tobacco", { category: "tobacco" })] }
  });
  const html = await renderCategory(state, "tobacco");
  assert.doesNotMatch(html, /href="\/uk\/blog\/|Корисні статті/);
  assert.deepEqual(state.calls, []);
});

const passThrough = ({ children }) =>
  React.createElement(React.Fragment, null, children);
const List = Object.assign(
  ({ children }) => React.createElement("ul", null, children),
  { Item: ({ children }) => React.createElement("li", null, children) }
);
const footerStubs = {
  "@/componets/atoms": {
    Button: ({ children, href }) =>
      React.createElement("a", { href }, children),
    Footer: passThrough,
    Icon: () => null,
    List,
    Wrapper: passThrough
  },
  "@/componets/molecules": { Logo: () => null, SocialButton: () => null },
  "@/utils/navigation": {
    locales,
    Link: ({ children, href }) => React.createElement("a", { href }, children)
  },
  "@/utils/helpers": { getLocale: ({ locale }) => locale }
};
const renderFooter = async (options) => {
  const state = setup({ ...options, extra: footerStubs });
  const { RootFooter } = state.load(
    resolve(src, "componets/templates/RootFooter/index.tsx")
  );
  const html = await render(RootFooter({ params: { locale: "uk" } }));
  return { ...state, html };
};

test("the footer links the blog when articles load and hides it without a throw when they fail", async (t) => {
  const healthy = await renderFooter();
  assert.match(healthy.html, /href="\/blog"/);
  assert.ok(healthy.html.includes(messages.uk.Nav.footerInfo.blog.name));

  const error = t.mock.method(console, "error", () => {});
  const failing = await renderFooter({ fail: true });
  assert.doesNotMatch(failing.html, /href="\/blog"/);
  assert.ok(!failing.html.includes(messages.uk.Nav.footerInfo.blog.name));
  assert.ok(failing.html.includes(messages.uk.Nav.footerInfo.links[0].name));
  assert.equal(error.mock.callCount(), 1);
});

test("the footer reads only the compact sitemap index and shares its cache key", async () => {
  const footer = await renderFooter();
  const { load, keys } = setup();
  const { listArticleSitemap, findArticleRedirect } = load(
    resolve(src, "lib/articles.ts")
  );
  await listArticleSitemap("uk");
  await findArticleRedirect("uk", "unknown");

  assert.equal(footer.keys.length, 1);
  assert.deepEqual(footer.calls, [["sitemap", "uk"]]);
  assert.deepEqual(new Set(keys).size, 2);
  assert.ok(keys.includes(footer.keys[0]));
});

test("an article displays a localized update date only after the publication day", async () => {
  for (const locale of locales) {
    for (const updatedAt of [
      "2026-11-19T23:59:59.000Z",
      "2026-11-20T23:59:59.000Z",
      "2026-11-21T00:00:00.000Z"
    ]) {
      const detailArticle = article("date-test", { updatedAt });
      const { detail } = setup({
        strapi: {
          ...defaultStrapi,
          details: {
            ...defaultStrapi.details,
            [locale]: { "date-test": detailArticle }
          }
        }
      });
      const html = await render(
        detail.default({ params: { locale, slug: "date-test" } })
      );
      assert.match(html, /data-blog-article="true"/);
      assert.match(html, /dateTime="2026-11-20"/i);
      const updated = updatedAt.startsWith("2026-11-21");
      assert.equal(
        html.includes(messages[locale].Blog.updated.split(" {date}")[0]),
        updated
      );
      assert.equal(html.includes(`dateTime="${updatedAt}"`), updated);
    }
  }
});
