import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { join } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";
import { runInRender } from "./support/next-store.mjs";

globalThis.AsyncLocalStorage ??= AsyncLocalStorage;

const baseUrl = "https://fixture.example";
const updatedAt = "2026-11-26T12:00:00.000Z";
const cover = {
  data: {
    attributes: {
      url: "https://strapi-hookah-images.s3.us-east-1.amazonaws.com/cover.png",
      alternativeText: "Fixture cover"
    }
  }
};
const card = (slug, extra = {}) => ({
  slug,
  title: "Fixture article",
  excerpt: null,
  cover,
  category: "coal",
  publishedOn: "2026-11-20",
  updatedAt,
  ...extra
});
const product = (name, category) => ({
  id: name,
  attributes: {
    name,
    compositeId: `1-${name}`,
    category: category ? { data: { attributes: { name: category } } } : null
  }
});
const article = (slug, extra = {}) => ({
  ...card(slug),
  metaDescription: "Fixture description",
  metaTitle: null,
  body: "# Fixture",
  brands: { data: [] },
  products: { data: [] },
  faq: [],
  localizations: [],
  ...extra
});

const page = (articles, pageCount = 1, total = articles.length) => ({
  articles: {
    data: articles.map((attributes) => ({ attributes })),
    meta: { pagination: { pageCount, total } }
  }
});

const setup = ({ answer, detail } = {}) => {
  const calls = [];
  const details = [];
  const cache = new Map();
  const load = createLoader({
    "@/lib/server": {
      cachedCatalog: async (key, fetch) => {
        const id = JSON.stringify(key);
        if (cache.has(id)) return cache.get(id);
        const value = await fetch();
        cache.set(id, value);
        return value;
      },
      fetchCatalogData: async (query, variables) => {
        const name = query.definitions[0].name.value;
        calls.push([name, variables]);
        return answer?.(name, variables) ?? page([]);
      },
      getCachedQuery: async ({ query, params, variables }) => {
        details.push([params.locale, variables.slug]);
        assert.ok(
          query.definitions.some(
            ({ name }) => name.value === "GetArticleBySlug"
          )
        );
        const row = detail?.(params.locale, variables.slug);
        return { data: page(row ? [row] : []) };
      }
    }
  });
  return {
    load,
    ...load(join(src, "lib/articles.ts")),
    calls,
    details,
    cache
  };
};

test("article alternates use real sibling slugs and the shared base URL", (t) => {
  const old = process.env.NEXT_PUBLIC_BASE_URL;
  process.env.NEXT_PUBLIC_BASE_URL = baseUrl + "/";
  t.after(() => {
    if (old === undefined) delete process.env.NEXT_PUBLIC_BASE_URL;
    else process.env.NEXT_PUBLIC_BASE_URL = old;
  });
  const { articleAlternates } = setup().load(
    join(src, "utils/seo/articleAlternates.ts")
  );
  const uk = baseUrl + "/uk/blog/uk-slug";
  const ru = baseUrl + "/ru/blog/ru-slug";
  assert.deepEqual(
    articleAlternates("uk", "uk-slug", [{ locale: "ru", slug: "ru-slug" }]),
    {
      canonical: uk,
      languages: { uk, ru, "x-default": uk }
    }
  );
  assert.deepEqual(
    articleAlternates("ru", "ru-slug", [{ locale: "uk", slug: "uk-slug" }]),
    {
      canonical: ru,
      languages: { uk, ru, "x-default": uk }
    }
  );
  assert.deepEqual(articleAlternates("uk", "uk-slug", []), {
    canonical: uk,
    languages: { uk, "x-default": uk }
  });
  assert.deepEqual(articleAlternates("ru", "ru-slug", []), {
    canonical: ru,
    languages: { ru, "x-default": ru }
  });
  assert.deepEqual(
    articleAlternates("uk", "uk-slug", [{ locale: "ru", slug: "uk-slug" }])
      .languages,
    { uk, ru: baseUrl + "/ru/blog/uk-slug", "x-default": uk }
  );
});

test("BlogPosting maps publication dates, canonical, cover CDN and shared organization", () => {
  const { load } = setup();
  const { articleJsonLd } = load(join(src, "utils/seo/articleJsonLd.ts"));
  const { STORE_ID, homeJsonLd } = load(join(src, "utils/seo/jsonLd.tsx"));
  const storeRef = {
    "@type": "OnlineStore",
    "@id": STORE_ID,
    name: "Hookah Store",
    url: "https://hookahstore.com.ua/uk"
  };
  const { SITE_OPEN_GRAPH_IMAGE_URL } = load(
    join(src, "utils/seo/openGraph.ts")
  );
  const { articleAlternates } = load(
    join(src, "utils/seo/articleAlternates.ts")
  );
  const row = article("fixture");
  const result = articleJsonLd("uk", row);
  assert.deepEqual(result, {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: row.title,
    description: row.metaDescription,
    image: "https://d2l5za98n7intq.cloudfront.net/cover.png",
    datePublished: row.publishedOn,
    dateModified: row.updatedAt,
    inLanguage: "uk",
    mainEntityOfPage: articleAlternates("uk", row.slug, []).canonical,
    author: storeRef,
    publisher: storeRef
  });
  const [store] = homeJsonLd({ locale: "uk", description: "d" });
  assert.equal(store.name, storeRef.name);
  assert.equal(store["@id"], STORE_ID);
  const backdated = articleJsonLd("uk", {
    ...row,
    publishedOn: "2026-12-08",
    updatedAt: "2026-12-07T23:08:17.553Z"
  });
  assert.equal(backdated.datePublished, "2026-12-08");
  assert.equal(backdated.dateModified, "2026-12-08");
  for (const missing of [null, { data: null }]) {
    const noCover = articleJsonLd("ru", { ...row, cover: missing });
    assert.equal(noCover.image, SITE_OPEN_GRAPH_IMAGE_URL);
    assert.equal(noCover.inLanguage, "ru");
    assert.deepEqual(noCover.publisher, storeRef);
  }
});

test("FAQPage maps the question-answer pairs and omits an empty FAQ", () => {
  const { articleFaqJsonLd } = setup().load(
    join(src, "utils/seo/articleJsonLd.ts")
  );
  assert.equal(articleFaqJsonLd([], "uk"), null);
  assert.deepEqual(
    articleFaqJsonLd([{ question: "Why?", answer: "Because." }], "uk"),
    {
      "@context": "https://schema.org",
      "@type": "FAQPage",
      mainEntity: [
        {
          "@type": "Question",
          name: "Why?",
          acceptedAnswer: { "@type": "Answer", text: "Because." }
        }
      ]
    }
  );
});

test("related articles are in the same category, exclude current, and sort newest first", () => {
  const { pickRelated } = setup();
  const current = card("current");
  const rows = [
    card("older", { publishedOn: "2026-10-01" }),
    current,
    card("z-tie"),
    card("a-tie"),
    card("different-category", { category: "hookah" }),
    card("newer", { publishedOn: "2026-11-24" })
  ];
  const original = rows.slice();
  assert.deepEqual(
    pickRelated(rows, current, 3).map(({ slug }) => slug),
    ["newer", "a-tie", "z-tie"]
  );
  assert.deepEqual(rows, original);
});

const TOPICS = {
  hookah: [
    "budova-kalianu",
    "yak-zibraty-kalian",
    "yak-pochystyty-kalian",
    "yak-vybraty-kalian",
    "yak-kuryty-kalian",
    "chomu-kalian-ne-tiahne",
    "elektronnyi-kalian",
    "yak-zrobyty-kalian"
  ],
  accessory: [
    "shcho-take-kalaud",
    "personalnyi-mundshtuk",
    "yak-vybraty-kolbu",
    "yaku-chashu-vybraty",
    "dyfuzor-dlia-kalianu"
  ],
  coal: ["yak-rozpalyty-vuhillia", "yake-vuhillia-vybraty"],
  tobacco: ["zapravka-dlia-kalianu", "kalian-bez-nikotynu"],
  bong: [
    "yak-vybraty-bonh",
    "rozmir-shlifa-bonha",
    "yak-vybraty-hrynder",
    "yak-chystyty-bonh",
    "perkolyator-u-bonhu",
    "shcho-take-vodnyk",
    "yak-vybraty-trubku",
    "hrynder-svoimy-rukamy"
  ],
  pod: [
    "yaku-pod-systemu-kupyty",
    "vaporesso-eco-nano-2-chy-pro",
    "elf-bar-elfx-kartrydzhi",
    "yak-zapravyty-podik",
    "shcho-take-podik",
    "skilky-koshtuie-podik"
  ]
};
const CMS_CATEGORY = {
  "rozmir-shlifa-bonha": "accessory",
  "yak-vybraty-hrynder": "accessory"
};
const topicOf = Object.fromEntries(
  Object.entries(TOPICS).flatMap(([topic, slugs]) =>
    slugs.map((slug) => [slug, topic])
  )
);
const HOOKAH_SIDE = new Set(["hookah", "accessory", "coal", "tobacco"]);
const allArticles = Object.keys(topicOf).map((slug, index) =>
  card(slug, {
    category:
      CMS_CATEGORY[slug] ??
      (HOOKAH_SIDE.has(topicOf[slug]) ? topicOf[slug] : "general"),
    publishedOn: `2026-${String(1 + (index % 12)).padStart(2, "0")}-${String(
      10 + index
    ).padStart(2, "0")}`
  })
);
const bySlug = (slug) => allArticles.find((row) => row.slug === slug);

test("related articles follow the topic of each of the 31 articles", () => {
  const { pickRelated } = setup();
  assert.equal(allArticles.length, 31);
  for (const current of allArticles) {
    const topic = topicOf[current.slug];
    const slugs = pickRelated(allArticles, current).map(({ slug }) => slug);
    const own = TOPICS[topic].filter((slug) => slug !== current.slug);
    assert.ok(slugs.length > 0, `${current.slug} has no related articles`);
    assert.ok(slugs.length <= 3, current.slug);
    assert.ok(!slugs.includes(current.slug), current.slug);
    assert.equal(new Set(slugs).size, slugs.length, current.slug);
    const ownShown = slugs.filter((slug) => topicOf[slug] === topic);
    assert.deepEqual(
      slugs.slice(0, ownShown.length),
      ownShown,
      `${current.slug} does not lead with its own topic`
    );
    assert.deepEqual(
      ownShown,
      own
        .map(bySlug)
        .sort((a, b) => b.publishedOn.localeCompare(a.publishedOn))
        .map(({ slug }) => slug)
        .filter((slug) => own.length <= 3 || ownShown.includes(slug)),
      `${current.slug} does not show its own topic newest first`
    );
    assert.equal(ownShown.length, Math.min(own.length, 3), current.slug);
    if (own.length >= 2) {
      assert.ok(
        slugs.every((slug) => topicOf[slug] === topic),
        `${current.slug} mixes topics: ${slugs}`
      );
    } else {
      assert.equal(slugs.length, 3, `${current.slug} is not filled`);
    }
    for (const slug of slugs) {
      if (HOOKAH_SIDE.has(topic)) {
        assert.ok(HOOKAH_SIDE.has(topicOf[slug]), `${current.slug}: ${slug}`);
      } else {
        assert.equal(topicOf[slug], topic, `${current.slug}: ${slug}`);
      }
    }
  }
});

const PUBLISHED_ON = {
  "budova-kalianu": "2026-12-02",
  "yak-zibraty-kalian": "2026-12-02",
  "yak-pochystyty-kalian": "2026-12-02",
  "yak-vybraty-kalian": "2026-12-02",
  "shcho-take-kalaud": "2026-12-02",
  "personalnyi-mundshtuk": "2026-12-02",
  "yak-vybraty-kolbu": "2026-12-08",
  "yaku-chashu-vybraty": "2026-12-02",
  "yak-rozpalyty-vuhillia": "2026-12-02",
  "yake-vuhillia-vybraty": "2026-12-02",
  "zapravka-dlia-kalianu": "2026-12-08",
  "kalian-bez-nikotynu": "2026-12-25",
  "yak-kuryty-kalian": "2026-12-25",
  "chomu-kalian-ne-tiahne": "2026-12-25",
  "yak-vybraty-bonh": "2026-12-08",
  "rozmir-shlifa-bonha": "2026-12-08",
  "yak-vybraty-hrynder": "2026-12-08",
  "yak-chystyty-bonh": "2026-12-14",
  "perkolyator-u-bonhu": "2026-12-14",
  "shcho-take-vodnyk": "2026-12-24",
  "yak-vybraty-trubku": "2026-12-24",
  "yaku-pod-systemu-kupyty": "2026-12-11",
  "vaporesso-eco-nano-2-chy-pro": "2026-12-11",
  "elf-bar-elfx-kartrydzhi": "2026-12-11",
  "yak-zapravyty-podik": "2026-12-25",
  "elektronnyi-kalian": "2027-01-01",
  "yak-zrobyty-kalian": "2027-01-01",
  "dyfuzor-dlia-kalianu": "2027-01-01",
  "shcho-take-podik": "2027-01-01",
  "skilky-koshtuie-podik": "2027-01-01",
  "hrynder-svoimy-rukamy": "2027-01-01"
};

for (const [name, rows] of [
  ["fixture", allArticles],
  [
    "published",
    allArticles.map((row) => ({
      ...row,
      publishedOn: PUBLISHED_ON[row.slug]
    }))
  ]
]) {
  test(`every article of a topic with two or more members is shown by another one (${name} dates)`, () => {
    const { pickRelated } = setup();
    const inbound = new Map(rows.map(({ slug }) => [slug, 0]));
    for (const current of rows) {
      for (const { slug } of pickRelated(rows, current)) {
        inbound.set(slug, inbound.get(slug) + 1);
      }
    }
    for (const [slug, count] of inbound) {
      if (TOPICS[topicOf[slug]].length >= 2) {
        assert.ok(count > 0, `${slug} is shown by no other article`);
      }
    }
  });
}

test("related lists of a bong and a hookah article on published dates", () => {
  const { pickRelated } = setup();
  const rows = allArticles.map((row) => ({
    ...row,
    publishedOn: PUBLISHED_ON[row.slug]
  }));
  const related = (slug) =>
    pickRelated(
      rows,
      rows.find((row) => row.slug === slug)
    ).map((row) => row.slug);
  assert.deepEqual(related("yak-chystyty-bonh"), [
    "rozmir-shlifa-bonha",
    "yak-vybraty-bonh",
    "yak-vybraty-hrynder"
  ]);
  assert.deepEqual(related("yak-vybraty-hrynder"), [
    "hrynder-svoimy-rukamy",
    "shcho-take-vodnyk",
    "yak-vybraty-trubku"
  ]);
  assert.deepEqual(related("yak-vybraty-kalian"), [
    "elektronnyi-kalian",
    "yak-zrobyty-kalian",
    "yak-zibraty-kalian"
  ]);
});

test("a thin hookah-side topic fills from its nearest topic first", () => {
  const { pickRelated } = setup();
  const topics = (slug) =>
    pickRelated(allArticles, bySlug(slug)).map((row) => topicOf[row.slug]);
  assert.deepEqual(topics("yak-rozpalyty-vuhillia"), [
    "coal",
    "accessory",
    "accessory"
  ]);
  assert.deepEqual(topics("zapravka-dlia-kalianu"), [
    "tobacco",
    "hookah",
    "hookah"
  ]);
});

test("an article missing from the topic map keeps the category rule", () => {
  const { pickRelated } = setup();
  const current = card("new-article", { category: "coal" });
  assert.deepEqual(
    pickRelated([...allArticles, current], current).map(({ slug }) => slug),
    allArticles
      .filter(({ category }) => category === "coal")
      .sort((a, b) => b.publishedOn.localeCompare(a.publishedOn))
      .map(({ slug }) => slug)
  );
});

test("only products with an explicitly allowed non-tobacco category reach the article", async () => {
  const products = [
    product("tobacco", "tobacco"),
    product("coal", "coal"),
    product("hookah", "hookah"),
    product("accessory", "accessory"),
    product("no-category", null),
    product("unknown", "other")
  ];
  const { filterArticleProducts, getArticle, load } = setup({
    answer: () => page([{ slug: "fixture", localizations: [] }]),
    detail: () => article("fixture", { products: { data: products } })
  });
  assert.deepEqual(
    filterArticleProducts(products).map(({ id }) => id),
    ["coal", "hookah", "accessory"]
  );
  const { renderStore } = load(join(src, "lib/nextStore.ts"));
  const [row, tags] = await runInRender(
    { urlPathname: "/uk/blog/fixture", isStaticGeneration: true },
    async () => [await getArticle("uk", "fixture"), renderStore().tags]
  );
  assert.deepEqual(
    row.products.data.map(({ id }) => id),
    ["coal", "hookah", "accessory"]
  );
  assert.deepEqual(tags, [
    "catalog:c:1-coal",
    "catalog:c:1-hookah",
    "catalog:c:1-accessory"
  ]);
  assert.equal(products.length, 6);
});

test("strict listing sends category and requested limit and caches successful values", async () => {
  const fixture = card("fixture");
  const { listArticles, calls, cache } = setup({
    answer: () => page([fixture])
  });
  assert.deepEqual(await listArticles("uk", { category: "coal", limit: 3 }), [
    fixture
  ]);
  assert.deepEqual(calls, [
    [
      "GetArticles",
      {
        locale: "uk",
        filters: { category: { eq: "coal" } },
        page: 1,
        pageSize: 3
      }
    ]
  ]);
  await listArticles("uk", { category: "coal", limit: 3 });
  assert.equal(calls.length, 1);
  assert.equal(cache.size, 1);
});

test("list and sitemap traverse all pages rather than silently truncating at Strapi maxLimit", async () => {
  const rows = Array.from({ length: 251 }, (_, i) => card(String(i)));
  const { listArticles, listArticleSitemapSafe, calls } = setup({
    answer: (_, { page: number, pageSize }) =>
      page(
        rows.slice((number - 1) * pageSize, number * pageSize),
        2,
        rows.length
      )
  });
  assert.equal((await listArticles("uk")).length, 251);
  assert.equal((await listArticleSitemapSafe("ru")).length, 251);
  assert.deepEqual(
    calls.map(([name, { locale, page, pageSize }]) => [
      name,
      locale,
      page,
      pageSize
    ]),
    [
      ["GetArticles", "uk", 1, 250],
      ["GetArticles", "uk", 2, 250],
      ["GetArticleSitemap", "ru", 1, 250],
      ["GetArticleSitemap", "ru", 2, 250]
    ]
  );
});

test("strict listing throws; safe list logs once and never caches a failed result", async (t) => {
  let shouldFail = true;
  const fixture = card("fixture");
  const error = new Error("Strapi unavailable");
  const { listArticles, listArticlesSafe, cache, calls } = setup({
    answer: () => {
      if (shouldFail) throw error;
      return page([fixture]);
    }
  });
  const log = t.mock.method(console, "error", () => {});
  await assert.rejects(listArticles("uk"), error);
  assert.equal(log.mock.callCount(), 0);
  assert.deepEqual(await listArticlesSafe("uk"), []);
  assert.equal(log.mock.callCount(), 1);
  assert.equal(cache.size, 0);
  shouldFail = false;
  assert.deepEqual(await listArticlesSafe("uk"), [fixture]);
  assert.equal(calls.length, 3);
  assert.equal(cache.size, 1);
  assert.deepEqual(await listArticlesSafe("uk"), [fixture]);
  assert.equal(calls.length, 3);
});

test("safe sitemap list does not cache a partially read list after a later page fails", async (t) => {
  const rows = Array.from({ length: 251 }, (_, i) => card(String(i)));
  let fail = true;
  const { listArticleSitemapSafe, calls, cache } = setup({
    answer: (_, { page: number, pageSize }) => {
      if (number === 2 && fail) throw new Error("Strapi unavailable");
      return page(
        rows.slice((number - 1) * pageSize, number * pageSize),
        2,
        rows.length
      );
    }
  });
  const log = t.mock.method(console, "error", () => {});
  assert.deepEqual(await listArticleSitemapSafe("uk"), []);
  assert.equal(log.mock.callCount(), 1);
  assert.equal(cache.size, 0);
  fail = false;
  assert.equal((await listArticleSitemapSafe("uk")).length, 251);
  assert.equal(calls.length, 4);
  assert.equal(cache.size, 1);
});

test("the strict sitemap index resolves translations, untranslated articles and collisions without detail reads", async () => {
  const {
    findArticleInOtherLocale,
    findArticleRedirect,
    getArticle,
    details,
    calls,
    cache
  } = setup({
    answer: (_, { locale }) =>
      page(
        locale === "uk"
          ? [
              {
                slug: "uk-slug",
                localizations: [{ locale: "ru", slug: "ru-slug" }]
              },
              { slug: "only-uk", localizations: [] },
              {
                slug: "same-slug",
                localizations: [{ locale: "ru", slug: "same-slug" }]
              },
              {
                slug: "collision",
                localizations: [{ locale: "ru", slug: "different" }]
              }
            ]
          : [
              {
                slug: "ru-slug",
                localizations: [{ locale: "uk", slug: "uk-slug" }]
              },
              { slug: "collision", localizations: [] },
              {
                slug: "different",
                localizations: [{ locale: "uk", slug: "collision" }]
              }
            ]
      )
  });
  assert.deepEqual(await findArticleInOtherLocale("uk", "ru-slug"), {
    kind: "translation",
    slug: "uk-slug"
  });
  assert.deepEqual(await findArticleInOtherLocale("ru", "uk-slug"), {
    kind: "translation",
    slug: "ru-slug"
  });
  assert.deepEqual(await findArticleInOtherLocale("ru", "only-uk"), {
    kind: "untranslated"
  });
  assert.deepEqual(await findArticleInOtherLocale("ru", "same-slug"), {
    kind: "untranslated"
  });
  assert.equal(await findArticleRedirect("ru", "uk-slug"), "/ru/blog/ru-slug");
  assert.equal(await findArticleRedirect("ru", "only-uk"), "/ru/blog");
  assert.equal(await findArticleRedirect("ru", "collision"), null);
  for (let n = 0; n < 20; n++) {
    const slug = `unknown-${n}`;
    assert.equal(await findArticleRedirect("uk", slug), null);
    assert.equal(await getArticle("uk", slug), null);
  }
  assert.equal(cache.size, 2);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(([name]) => name === "GetArticleSitemap"));
  assert.deepEqual(details, []);
});

test("a failed index read throws and does not cache a missing result", async () => {
  const { findArticleInOtherLocale, findArticleRedirect, getArticle, cache } =
    setup({
      answer: () => {
        throw new Error("Strapi is down");
      }
    });
  await assert.rejects(
    findArticleInOtherLocale("uk", "ru-slug"),
    /Strapi is down/
  );
  await assert.rejects(findArticleRedirect("uk", "ru-slug"), /Strapi is down/);
  await assert.rejects(getArticle("uk", "uk-slug"), /Strapi is down/);
  assert.equal(cache.size, 0);
});

test("malformed and overlong slugs miss without querying Strapi", async () => {
  const { getArticle, findArticleInOtherLocale, details, calls } = setup({
    answer: () =>
      page([
        { slug: "a-1-b", localizations: [] },
        { slug: "a".repeat(200), localizations: [] }
      ]),
    detail: (_, slug) => article(slug)
  });
  for (const slug of [
    "Upper",
    "a--b",
    "-a",
    "a-",
    "a_b",
    "%D0%B0",
    "a/b",
    "",
    "a".repeat(201)
  ]) {
    assert.equal(await getArticle("uk", slug), null, slug);
    assert.deepEqual(await findArticleInOtherLocale("uk", slug), {
      kind: "missing"
    });
  }
  assert.equal(details.length, 0);
  assert.equal(calls.length, 0);
  assert.equal((await getArticle("uk", "a-1-b")).slug, "a-1-b");
  assert.equal((await getArticle("uk", "a".repeat(200))).slug, "a".repeat(200));
});

test("sitemap emits localized blogs only when nonempty and per-article sibling hreflang", () => {
  const { load } = setup();
  const { buildArticleSitemap } = load(
    join(src, "utils/seo/articleSitemap.ts")
  );
  const { baseUrl } = load(join(src, "utils/seo/alternates.ts"));
  const ukBlog = baseUrl() + "/uk/blog";
  const ruBlog = baseUrl() + "/ru/blog";
  const uk = ukBlog + "/uk-slug";
  const ru = ruBlog + "/ru-slug";
  const ukOnly = ukBlog + "/only-uk";
  const ukRows = [
    {
      slug: "uk-slug",
      updatedAt,
      localizations: [{ locale: "ru", slug: "ru-slug" }]
    },
    { slug: "only-uk", updatedAt, localizations: [] }
  ];
  const ruRows = [
    {
      slug: "ru-slug",
      updatedAt,
      localizations: [{ locale: "uk", slug: "uk-slug" }]
    }
  ];
  const entries = buildArticleSitemap({ uk: ukRows, ru: ruRows });
  assert.deepEqual(entries, [
    {
      url: ukBlog,
      lastModified: updatedAt,
      priority: 0.6,
      changeFrequency: "weekly",
      alternates: { languages: { uk: ukBlog, ru: ruBlog, "x-default": ukBlog } }
    },
    {
      url: uk,
      priority: 0.6,
      lastModified: updatedAt,
      alternates: { languages: { uk, ru, "x-default": uk } }
    },
    {
      url: ukOnly,
      priority: 0.6,
      lastModified: updatedAt,
      alternates: { languages: { uk: ukOnly, "x-default": ukOnly } }
    },
    {
      url: ruBlog,
      lastModified: updatedAt,
      priority: 0.6,
      changeFrequency: "weekly",
      alternates: { languages: { uk: ukBlog, ru: ruBlog, "x-default": ukBlog } }
    },
    {
      url: ru,
      priority: 0.6,
      lastModified: updatedAt,
      alternates: { languages: { uk, ru, "x-default": uk } }
    }
  ]);
  assert.deepEqual(buildArticleSitemap({ uk: [], ru: [] }), []);
  const ruOnly = buildArticleSitemap({
    uk: [],
    ru: [{ slug: "only-ru", updatedAt, localizations: [] }]
  });
  assert.deepEqual(
    ruOnly.map(({ url }) => url),
    [ruBlog, ruBlog + "/only-ru"]
  );
  assert.deepEqual(ruOnly[0].alternates.languages, {
    ru: ruBlog,
    "x-default": ruBlog
  });
});

test("an article and its blog index take the CMS change date, never one before publication", () => {
  const { load } = setup();
  const { buildArticleSitemap } = load(
    join(src, "utils/seo/articleSitemap.ts")
  );
  const entries = buildArticleSitemap({
    uk: [
      {
        slug: "edited",
        publishedOn: "2026-11-20",
        updatedAt: "2026-12-03T09:30:00.000Z",
        localizations: []
      },
      {
        slug: "backdated",
        publishedOn: "2026-12-05",
        updatedAt: "2026-12-01T08:00:00.000Z",
        localizations: []
      },
      { slug: "undated", updatedAt, localizations: [] }
    ],
    ru: []
  });
  const lastmod = Object.fromEntries(
    entries.map(({ url, lastModified }) => [url.split("/").pop(), lastModified])
  );
  assert.deepEqual(lastmod, {
    blog: "2026-12-05",
    edited: "2026-12-03T09:30:00.000Z",
    backdated: "2026-12-05",
    undated: updatedAt
  });
});

test("the blog index takes its latest article date that is not in the future", () => {
  const { load } = setup();
  const { buildArticleSitemap } = load(
    join(src, "utils/seo/articleSitemap.ts")
  );
  const row = (slug, publishedOn) => ({
    slug,
    publishedOn,
    updatedAt: "2026-11-01T08:00:00.000Z",
    localizations: []
  });
  const now = new Date("2026-12-11T12:00:00.000Z");
  const [blog] = buildArticleSitemap(
    { uk: [row("past", "2026-12-04"), row("scheduled", "2026-12-20")], ru: [] },
    now
  );
  assert.equal(blog.lastModified, "2026-12-04");
  const [future] = buildArticleSitemap(
    { uk: [row("scheduled", "2026-12-20")], ru: [] },
    now
  );
  assert.equal(future.lastModified, undefined);
});

test("a failed locale rejects the whole sitemap replacement", async () => {
  const { load } = setup({
    answer: (_, { locale }) => {
      if (locale === "ru") throw new Error("Strapi unavailable");
      return page([{ slug: "only-uk", updatedAt, localizations: [] }]);
    }
  });
  const { loadArticleSitemap } = load(join(src, "utils/seo/articleSitemap.ts"));
  await assert.rejects(loadArticleSitemap(), /Strapi unavailable/);
});

test("the last article page must account for every reported row", async () => {
  const { listArticleSitemap, cache } = setup({
    answer: () =>
      page([{ slug: "only-row", updatedAt, localizations: [] }], 1, 2)
  });
  await assert.rejects(listArticleSitemap("ru"), /incomplete article list/);
  assert.equal(cache.size, 0);
});

test("a pod or bong article with no topic neighbour borrows hookah-side articles only, the other of the two last", () => {
  const { pickRelated } = setup();
  const withoutPods = (keep) =>
    allArticles.filter(
      ({ slug }) => topicOf[slug] !== "pod" || keep.includes(slug)
    );
  const lonePod = withoutPods(["yaku-pod-systemu-kupyty"]);
  const lone = pickRelated(lonePod, bySlug("yaku-pod-systemu-kupyty"));
  assert.equal(lone.length, 3);
  assert.ok(
    lone.every(({ slug }) => HOOKAH_SIDE.has(topicOf[slug])),
    lone.map(({ slug }) => slug).join()
  );

  const onlyBongsAndPod = allArticles.filter(
    ({ slug }) => topicOf[slug] === "bong" || slug === "yaku-pod-systemu-kupyty"
  );
  assert.deepEqual(
    pickRelated(onlyBongsAndPod, bySlug("yaku-pod-systemu-kupyty")).map(
      ({ slug }) => topicOf[slug]
    ),
    ["bong", "bong", "bong"]
  );
});

test("two pod articles show each other and borrow nothing", () => {
  const { pickRelated } = setup();
  const keep = ["yaku-pod-systemu-kupyty", "elf-bar-elfx-kartrydzhi"];
  const rows = allArticles.filter(
    ({ slug }) => topicOf[slug] !== "pod" || keep.includes(slug)
  );
  assert.deepEqual(
    pickRelated(rows, bySlug("yaku-pod-systemu-kupyty")).map(
      ({ slug }) => slug
    ),
    ["elf-bar-elfx-kartrydzhi"]
  );
});

test("an article that shows the bong guide joins the bong topic whatever its category", () => {
  const { pickRelated } = setup();
  const guide = card("any-address", {
    category: "general",
    guide: "bong",
    publishedOn: "2026-12-30"
  });
  const rows = [...allArticles, guide];
  const topics = { ...topicOf, [guide.slug]: "bong" };

  const own = pickRelated(rows, guide).map(({ slug }) => slug);
  assert.equal(own.length, 3);
  for (const slug of own) assert.equal(topics[slug], "bong", slug);

  const showing = TOPICS.bong.filter((slug) =>
    pickRelated(rows, bySlug(slug)).includes(guide)
  );
  assert.ok(showing.length > 0, "no bong article shows the guide");
  for (const row of allArticles) {
    if (topicOf[row.slug] === "bong") continue;
    assert.ok(!pickRelated(rows, row).includes(guide), row.slug);
  }

  const pair = [bySlug("rozmir-shlifa-bonha"), guide, bySlug("budova-kalianu")];
  assert.deepEqual(pickRelated(pair, pair[0]), [guide]);
  assert.deepEqual(pickRelated(pair, guide), [pair[0]]);
});

test("an article that shows the heat guide is a coal article whatever its slug", () => {
  const { pickRelated } = setup();
  const slug = "yak-zibraty-kalian";
  const rows = allArticles.map((row) =>
    row.slug === slug ? { ...row, guide: "heat" } : row
  );
  const guide = rows.find((row) => row.slug === slug);
  const related = (current) =>
    pickRelated(rows, current).map((row) => row.slug);

  assert.deepEqual(related(guide).sort(), [...TOPICS.coal].sort());
  for (const coal of TOPICS.coal) {
    assert.deepEqual(
      related(rows.find((row) => row.slug === coal)).sort(),
      [slug, ...TOPICS.coal.filter((other) => other !== coal)].sort()
    );
  }
  for (const hookah of TOPICS.hookah) {
    if (hookah === slug) continue;
    const shown = related(rows.find((row) => row.slug === hookah));
    assert.ok(!shown.includes(slug), hookah);
    assert.ok(
      shown.every((other) => topicOf[other] === "hookah"),
      hookah
    );
  }
});

test("an unknown guide id leaves the slug and category rules as they are", () => {
  const { pickRelated } = setup();
  for (const guide of ["nonsense", "constructor", "Bong", ""]) {
    const fresh = card("new-article", { category: "coal", guide });
    assert.deepEqual(
      pickRelated([...allArticles, fresh], fresh),
      pickRelated([...allArticles, fresh], { ...fresh, guide: null }),
      guide
    );
    for (const row of allArticles) {
      assert.deepEqual(
        pickRelated(allArticles, { ...row, guide }),
        pickRelated(allArticles, row),
        `${row.slug} ${guide}`
      );
    }
    const rows = allArticles.map((row) => ({ ...row, guide }));
    assert.deepEqual(
      pickRelated(rows, rows[0]).map(({ slug }) => slug),
      pickRelated(allArticles, allArticles[0]).map(({ slug }) => slug),
      guide
    );
  }
});
