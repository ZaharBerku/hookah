import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import {
  React,
  article,
  base,
  card,
  defaultStrapi,
  jsonLd,
  locales,
  messages,
  relation,
  render,
  setup
} from "./support/blog-pages.mjs";
import { createLoader, src } from "./support/load-tsx.mjs";
import { isNotFound } from "./support/next-store.mjs";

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

const coverOf = (slug) =>
  relation({
    url: `https://strapi-hookah-images.s3.us-east-1.amazonaws.com/${slug}.png`,
    alternativeText: null,
    width: 1600,
    height: 900
  });
const GUIDE_ROWS = [
  card("plain-new", { publishedOn: "2026-12-30", guide: null }),
  card("guide-new", { publishedOn: "2026-12-29", guide: "water" }),
  card("plain-mid", { publishedOn: "2026-12-28", guide: "unknown" }),
  card("guide-old", { publishedOn: "2026-12-27", guide: "bong" }),
  card("plain-old", { publishedOn: "2026-12-26", guide: null })
].map((row) => ({ ...row, cover: coverOf(row.slug) }));
// Every guide has a text in both languages, so a language without one is made up.
const UKRAINIAN_ONLY = {
  "@/guides/locales": {
    hasGuideContent: (guide, locale) => locale === "uk" && Boolean(guide)
  }
};
const blogIndex = (locale, rows, extra) =>
  render(
    setup({
      strapi: { ...defaultStrapi, [locale]: rows },
      extra
    }).index.default({ params: { locale } })
  );
const cardSlugs = (html) =>
  [...html.matchAll(/href="\/(?:uk|ru)\/blog\/([^"]+)"/g)].map(
    ([, slug]) => slug
  );
const headings = (html, level) =>
  [
    ...html.matchAll(new RegExp(`<h${level}\\b[^>]*>([^<]*)</h${level}>`, "g"))
  ].map(([, text]) => text);
const badges = (html, locale = "uk") =>
  html.split(`>${messages[locale].Blog.guideBadge}</span>`).length - 1;

for (const locale of locales)
  test(`${locale}: the blog index shows the guides first, in a section of their own`, async () => {
    const html = await blogIndex(locale, GUIDE_ROWS);
    const copy = messages[locale].Blog;

    assert.deepEqual(headings(html, 2), [copy.guides, copy.articles]);
    const order = [
      "guide-new",
      "guide-old",
      "plain-new",
      "plain-mid",
      "plain-old"
    ];
    assert.deepEqual(cardSlugs(html), order);
    assert.deepEqual(
      headings(html, 3),
      order.map((slug) => `Title ${slug}`)
    );
    const [guides, others] = html.split(`>${copy.articles}</h2>`);
    assert.deepEqual(cardSlugs(guides), order.slice(0, 2));
    assert.equal(badges(guides, locale), 2);
    assert.equal(badges(others, locale), 0);

    const images = [...html.matchAll(/<img [^>]*>/g)].map(([tag]) => tag);
    assert.deepEqual(
      images.map((tag) => /fetchPriority="high"/.test(tag)),
      [true, false, false, false, false]
    );
    assert.deepEqual(
      images.map((tag) => /loading="lazy"/.test(tag)),
      [false, false, false, true, true]
    );
  });

const { GET_ARTICLES_QUERY, GET_ARTICLE_BY_SLUG_QUERY } = createLoader({})(
  resolve(src, "query/article.ts")
);
const articlesField = (query, operation) =>
  query.definitions.find(
    ({ kind, name }) =>
      kind === "OperationDefinition" && name.value === operation
  ).selectionSet.selections[0];
const select = (field, name) =>
  field.selectionSet.selections.find((child) => child.name?.value === name);

for (const [query, operation] of [
  [GET_ARTICLES_QUERY, "GetArticles"],
  [GET_ARTICLE_BY_SLUG_QUERY, "GetArticleBySlug"]
])
  test(`${operation} asks for the guide of an article`, () => {
    const field = articlesField(query, operation);
    assert.ok(select(select(select(field, "data"), "attributes"), "guide"));
  });

test("the article list asks for the newest first", () => {
  const sort = articlesField(GET_ARTICLES_QUERY, "GetArticles").arguments.find(
    ({ name }) => name.value === "sort"
  );
  assert.deepEqual(
    sort.value.values.map(({ value }) => value),
    ["publishedOn:desc", "slug:asc"]
  );
});

test("a blog of guides only has no empty second section", async () => {
  const html = await blogIndex(
    "uk",
    GUIDE_ROWS.filter(({ slug }) => slug.startsWith("guide"))
  );
  assert.deepEqual(headings(html, 2), [messages.uk.Blog.guides]);
  assert.equal(badges(html), 2);
});

test("a blog index without a guide in its locale is one plain list", async () => {
  const plain = GUIDE_ROWS.map((row) => ({ ...row, guide: null }));
  for (const [locale, rows, extra] of [
    ["ru", GUIDE_ROWS, UKRAINIAN_ONLY],
    ["ru", plain],
    ["uk", plain]
  ]) {
    const html = await blogIndex(locale, rows, extra);
    const titles = rows.map(({ title }) => title);
    assert.deepEqual(headings(html, 2), titles, locale);
    assert.deepEqual(headings(html, 3), [], locale);
    assert.equal(badges(html, locale), 0, locale);
    assert.doesNotMatch(html, /<section/);
    assert.match(
      html,
      /<\/p><\/div><ul class="grid gap-8 sm:grid-cols-2 lg:grid-cols-3"><li><article class="flex flex-col gap-3">/
    );
    assert.equal(html, await blogIndex(locale, plain));
  }
});

test("the guide badge is text beside the card link, with or without a cover", async () => {
  for (const cover of [null, coverOf("cover")]) {
    const html = await blogIndex("uk", [
      card("guide", { guide: "heat", cover })
    ]);
    const [link] = html.match(/<a [^>]*href="\/uk\/blog\/guide"[\s\S]*?<\/a>/);
    assert.ok(!link.includes(messages.uk.Blog.guideBadge));
    assert.equal(cardSlugs(html).length, 1);
    assert.equal(badges(html), 1);
  }
});

test("related articles carry the guide badge", async () => {
  const row = card("vybir-vuhillya");
  const { detail } = setup({
    strapi: {
      ...defaultStrapi,
      uk: [row, card("guide", { guide: "heat" }), card("plain")],
      details: {
        ...defaultStrapi.details,
        uk: { "vybir-vuhillya": article("vybir-vuhillya") }
      }
    }
  });
  const html = await render(
    detail.default({ params: { locale: "uk", slug: "vybir-vuhillya" } })
  );
  assert.deepEqual(cardSlugs(html).sort(), ["guide", "plain"]);
  assert.equal(badges(html), 1);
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
      ...options.extra,
      "@/componets/pages/ProductsPage": {
        ProductsPage: ({ intro }) =>
          React.createElement("div", { "data-catalog": "" }, intro)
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

test("the articles of a category page carry the guide badge in a language that has the guide", async () => {
  const rows = [card("guide", { guide: "heat" }), card("plain")];
  const strapi = { ...defaultStrapi, uk: rows, ru: rows };
  for (const [extra, russian] of [
    [undefined, 1],
    [UKRAINIAN_ONLY, 0]
  ]) {
    const state = categorySetup({ strapi, extra });
    assert.equal(badges(await renderCategory(state, "coal", "uk")), 1);
    assert.equal(
      badges(await renderCategory(state, "coal", "ru"), "ru"),
      russian
    );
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
  for (const locale of locales) {
    const state = categorySetup({
      minPrice: 137,
      strapi: {
        ...defaultStrapi,
        [locale]: [card("tobacco", { category: "tobacco" })]
      }
    });
    const html = await renderCategory(state, "tobacco", locale);
    assert.deepEqual(state.calls, []);
    assert.doesNotMatch(
      html,
      /href="\/(?:uk|ru)\/blog\/|Корисні статті|Полезные статьи/
    );
    assert.match(html, /137 грн/);
  }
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
