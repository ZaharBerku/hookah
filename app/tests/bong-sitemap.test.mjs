import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";

import { createLoader, src } from "./support/load-tsx.mjs";

const LANDING_PATHS = new Set(
  createLoader({})(resolve(src, "utils/catalog/bong.ts")).LANDINGS.map(
    ({ type, slug }) => `${type}/${slug}`
  )
);
const BASE = "https://hookahstore.com.ua";
const EMPTY_TOTALS = { types: {}, landings: {} };

const dated = (attributes, updatedAt) => ({
  data: { attributes: { ...attributes, updatedAt } }
});

const product = ({
  id,
  category,
  type,
  brand,
  updatedAt,
  ruUpdatedAt,
  typeUpdatedAt
}) => ({
  attributes: {
    compositeId: id,
    updatedAt,
    category: dated({ name: category }),
    type: type ? dated({ slugType: type }, typeUpdatedAt) : null,
    brand: dated({ slug: brand })
  },
  ruUpdatedAt
});

const OTHER_PRODUCTS = [
  product({
    id: "1-yahya",
    category: "hookah",
    brand: "yahya",
    updatedAt: "2026-03-01T10:00:00.000Z"
  }),
  product({
    id: "2-swipe",
    category: "tobacco",
    brand: "swipe",
    updatedAt: "2026-03-02T10:00:00.000Z"
  }),
  product({
    id: "3-coal",
    category: "coal",
    type: "kokosove",
    brand: "unity",
    updatedAt: "2026-03-03T10:00:00.000Z"
  }),
  product({
    id: "4-bowl",
    category: "accessory",
    type: "chasha",
    brand: "gorilla",
    updatedAt: "2026-03-04T10:00:00.000Z"
  })
];

const bong = (overrides) =>
  product({
    id: "10-bong",
    category: "bong",
    type: "bonhy",
    brand: "storm-hookah",
    updatedAt: "2026-02-01T10:00:00.000Z",
    ...overrides
  });

const loadSitemap = (t, { products, stubs }) => {
  const previous = process.env.NEXT_PUBLIC_BASE_URL;
  process.env.NEXT_PUBLIC_BASE_URL = BASE;
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_BASE_URL;
    else process.env.NEXT_PUBLIC_BASE_URL = previous;
  });
  return createLoader({
    "@/lib/sitemapSnapshot": { readSitemap: (generate) => generate() },
    "@/utils/seo/articleSitemap": { loadArticleSitemap: async () => [] },
    "@/lib/landingTotals": { fetchLandingTotals: async () => ({}) },
    "@/lib/catalogProducts": {
      fetchSitemapProducts: async () => ({
        uk: products.map(({ attributes }) => ({ attributes })),
        ru: products
          .filter(({ ruUpdatedAt }) => ruUpdatedAt)
          .map(({ attributes, ruUpdatedAt }) => ({
            attributes: {
              compositeId: attributes.compositeId,
              updatedAt: ruUpdatedAt
            }
          }))
      })
    },
    ...stubs
  })(resolve(src, "app/sitemapEntries.ts")).default;
};

const withTotals = (t, products, load) => {
  const calls = [];
  const sitemap = loadSitemap(t, {
    products,
    stubs: {
      "@/lib/bongTotals": {
        EMPTY_BONG_TOTALS: EMPTY_TOTALS,
        fetchBongTotals: (locale, signal) => {
          assert.ok(signal instanceof AbortSignal);
          calls.push(locale);
          return load(locale);
        }
      }
    }
  });
  return { sitemap, calls };
};

const pathsOf = (entries) => entries.map(({ url }) => new URL(url).pathname);

const bongPaths = (entries) =>
  pathsOf(entries)
    .filter((path) => path.includes("/bong"))
    .sort();

const landingPaths = (entries) =>
  bongPaths(entries).filter((path) =>
    LANDING_PATHS.has(path.split("/").slice(-2).join("/"))
  );

const entryOf = (entries, path) => {
  const matches = entries.filter(({ url }) => url === `${BASE}${path}`);
  assert.equal(matches.length, 1, path);
  return matches[0];
};

const both = (paths) =>
  ["ru", "uk"].flatMap((locale) => paths.map((path) => `/${locale}/${path}`));

const WITHOUT_LANDINGS = [
  "bong",
  "bong/bonhy",
  "bong/bonhy/storm-hookah",
  "bong/bonhy/storm-hookah/10-bong"
];

test("a catalog without bong products keeps the same sitemap", async (t) => {
  const { sitemap, calls } = withTotals(t, OTHER_PRODUCTS, () =>
    assert.fail("totals are not needed")
  );
  const pair = (path, priority, changeFrequency, date) =>
    ["uk", "ru"].map((locale) => ({
      url: `${BASE}/${locale}${path && `/${path}`}`,
      lastModified: date && new Date(date),
      priority,
      changeFrequency
    }));
  const listing = (path, date) => pair(path, 0.5, "monthly", date);
  const day = (number) => `2026-03-0${number}T10:00:00.000Z`;
  const typeListings = [
    ["coal/kokosove", day(3)],
    ["coal/kokosove/unity", day(3)],
    ["accessory/chasha", day(4)],
    ["accessory/chasha/gorilla", day(4)]
  ];

  assert.deepEqual(await sitemap(), [
    ...pair("", 1, "weekly", day(4)),
    ...pair("hookah", 0.8, "weekly", day(1)),
    ...pair("tobacco", 0.8, "weekly", day(2)),
    ...pair("coal", 0.8, "weekly", day(3)),
    ...pair("accessory", 0.8, "weekly", day(4)),
    ...["delivery-payment", "returns", "contacts", "about"].flatMap((path) =>
      pair(path, 0.3, "monthly")
    ),
    ...[
      ["hookah/yahya/1-yahya", day(1)],
      ["tobacco/swipe/2-swipe", day(2)],
      ["coal/kokosove/unity/3-coal", day(3)],
      ["accessory/chasha/gorilla/4-bowl", day(4)]
    ].flatMap(([path, date]) => listing(path, date)),
    ...listing("tobacco/swipe", day(2)),
    ...listing("hookah/yahya", day(1)),
    // Type listings alternate locales starting with ru.
    ...typeListings.flatMap(([path, date]) => listing(path, date).reverse())
  ]);
  assert.deepEqual(calls, []);
});

test("bong pages enter the sitemap with their first product", async (t) => {
  const { sitemap, calls } = withTotals(
    t,
    [...OTHER_PRODUCTS, bong()],
    async () => ({ types: { bonhy: 1 }, landings: { "bonhy/sklyani": 1 } })
  );
  const entries = await sitemap();

  assert.deepEqual(calls.sort(), ["ru", "uk"]);
  assert.deepEqual(
    bongPaths(entries),
    both([...WITHOUT_LANDINGS, "bong/bonhy/sklyani"]).sort()
  );
  for (const locale of ["uk", "ru"]) {
    const hub = entryOf(entries, `/${locale}/bong`);
    assert.equal(hub.priority, 0.8);
    assert.equal(hub.changeFrequency, "weekly");
    const landing = entryOf(entries, `/${locale}/bong/bonhy/sklyani`);
    assert.equal(landing.priority, 0.5);
    assert.equal(landing.changeFrequency, "monthly");
  }
});

test("a landing is listed only in locales where it has products", async (t) => {
  const { sitemap } = withTotals(t, [bong()], async (locale) => ({
    types: {},
    landings:
      locale === "uk"
        ? { "bonhy/sklyani": 1, "bonhy/do-20-sm": 2 }
        : { "bonhy/do-20-sm": 1 }
  }));
  assert.deepEqual(landingPaths(await sitemap()), [
    "/ru/bong/bonhy/do-20-sm",
    "/uk/bong/bonhy/do-20-sm",
    "/uk/bong/bonhy/sklyani"
  ]);
});

test("a landing with products only in ru is listed only in ru", async (t) => {
  const { sitemap } = withTotals(t, [bong()], async (locale) => ({
    types: {},
    landings: locale === "ru" ? { "bonhy/sklyani": 1 } : {}
  }));
  assert.deepEqual(landingPaths(await sitemap()), ["/ru/bong/bonhy/sklyani"]);
});

test("a later bong change moves the hub, type, brand and landing dates", async (t) => {
  const { sitemap } = withTotals(
    t,
    [
      bong({ ruUpdatedAt: "2026-02-02T10:00:00.000Z" }),
      bong({
        id: "11-bong",
        brand: "other-brand",
        updatedAt: "2026-05-01T10:00:00.000Z",
        ruUpdatedAt: "2026-06-01T10:00:00.000Z"
      }),
      product({
        id: "12-mill",
        category: "bong",
        type: "hryndery",
        brand: "storm-hookah",
        updatedAt: "2026-07-01T10:00:00.000Z"
      })
    ],
    async () => ({
      types: {},
      landings: { "bonhy/sklyani": 2, "bonhy/do-20-sm": 1 }
    })
  );
  const entries = await sitemap();
  const dateOf = (path) => entryOf(entries, path).lastModified?.toISOString();

  for (const path of ["bonhy", "bonhy/sklyani", "bonhy/do-20-sm"]) {
    assert.equal(dateOf(`/uk/bong/${path}`), "2026-05-01T10:00:00.000Z", path);
    assert.equal(dateOf(`/ru/bong/${path}`), "2026-06-01T10:00:00.000Z", path);
  }
  assert.equal(dateOf("/uk/bong/bonhy/other-brand"), dateOf("/uk/bong/bonhy"));
  assert.equal(dateOf("/uk/bong"), "2026-07-01T10:00:00.000Z");
});

test("pipe landings are counted apart from the bong landings of the same slug", async (t) => {
  const pipe = product({
    id: "20-pipe",
    category: "bong",
    type: "trubky",
    brand: "storm-hookah",
    updatedAt: "2026-04-01T10:00:00.000Z"
  });
  const { sitemap } = withTotals(t, [bong(), pipe], async () => ({
    types: {},
    landings: { "trubky/sklyani": 1, "trubky/derevyani": 0 }
  }));
  assert.deepEqual(landingPaths(await sitemap()), [
    "/ru/bong/trubky/sklyani",
    "/uk/bong/trubky/sklyani"
  ]);
});

test("a landing date follows a later change of its type", async (t) => {
  const { sitemap } = withTotals(
    t,
    [bong({ typeUpdatedAt: "2026-08-01T10:00:00.000Z" })],
    async () => ({ types: {}, landings: { "bonhy/sklyani": 1 } })
  );
  assert.equal(
    entryOf(
      await sitemap(),
      "/uk/bong/bonhy/sklyani"
    ).lastModified?.toISOString(),
    "2026-08-01T10:00:00.000Z"
  );
});

const totalsData = (landings) =>
  Object.fromEntries(
    [
      ...Array.from({ length: 7 }, (_, index) => `t${index}`),
      ...Array.from({ length: 10 }, (_, index) => `l${index}`)
    ].map((alias, index) => [
      alias,
      { meta: { pagination: { total: landings[index - 7] ?? 0 } } }
    ])
  );

// `read` answers the request Strapi gets; the data cache holds an answer from before.
const withStrapiTotals = (t, read, cached = async () => totalsData([])) =>
  loadSitemap(t, {
    products: [bong()],
    stubs: {
      "@/lib/server": {
        fetchCatalogData: (query, variables, signal) => {
          assert.ok(signal instanceof AbortSignal);
          return read({ query, variables });
        },
        cachedQuery: async (request) => ({ data: await cached(request) })
      }
    }
  });

test("the sitemap counts bong landings straight from Strapi, as it reads its products", async (t) => {
  const sitemap = withStrapiTotals(
    t,
    async () => totalsData([1]),
    async () => totalsData([])
  );
  assert.deepEqual(landingPaths(await sitemap()), [
    "/ru/bong/bonhy/sklyani",
    "/uk/bong/bonhy/sklyani"
  ]);
});

test("a Strapi that rejects the totals query yields no landing pages", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const sitemap = withStrapiTotals(t, async () => {
    throw Object.assign(new Error("Unknown field"), {
      networkError: { statusCode: 400 }
    });
  });

  assert.deepEqual(bongPaths(await sitemap()), both(WITHOUT_LANDINGS).sort());
  assert.equal(warn.mock.callCount(), 2);
});

test("a failing totals read fails the sitemap", async (t) => {
  const sitemap = withStrapiTotals(t, async () => {
    throw Object.assign(new Error("Strapi answered 503"), {
      networkError: { statusCode: 503 }
    });
  });
  await assert.rejects(sitemap(), /Strapi answered 503/);

  const plain = withTotals(t, [bong()], async () => {
    throw new Error("Strapi is down");
  });
  await assert.rejects(plain.sitemap(), /Strapi is down/);
});

test("a totals read that never answers fails the sitemap", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { sitemap, calls } = withTotals(
    t,
    [bong()],
    () => new Promise(() => {})
  );
  const rejected = assert.rejects(sitemap(), /landing totals timed out/);
  for (let turn = 0; turn < 100 && calls.length < 2; turn++)
    await setImmediate();
  assert.deepEqual(calls.sort(), ["ru", "uk"]);
  t.mock.timers.tick(20_000);
  await rejected;
});

test("the sitemap reads at most one totals query per locale at a time under a shared deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = [];
  const signals = new Set();
  const released = Promise.withResolvers();
  const read = (kind) => (locale, signal) => {
    assert.ok(signal instanceof AbortSignal);
    signals.add(signal);
    calls.push(`${kind}:${locale}`);
    return kind === "bong" ? released.promise : new Promise(() => {});
  };
  const sitemap = loadSitemap(t, {
    products: [OTHER_PRODUCTS[0], bong()],
    stubs: {
      "@/lib/bongTotals": {
        EMPTY_BONG_TOTALS: EMPTY_TOTALS,
        fetchBongTotals: read("bong")
      },
      "@/lib/landingTotals": { fetchLandingTotals: read("landing") }
    }
  });
  let settled = false;
  const rejected = assert
    .rejects(sitemap(), /landing totals timed out/)
    .finally(() => (settled = true));
  for (let turn = 0; turn < 100 && calls.length < 2; turn++)
    await setImmediate();
  assert.deepEqual(calls.sort(), ["bong:ru", "bong:uk"]);
  t.mock.timers.tick(8_000);
  await setImmediate();
  assert.equal(settled, false);
  released.resolve(EMPTY_TOTALS);
  for (let turn = 0; turn < 100 && calls.length < 4; turn++)
    await setImmediate();
  assert.deepEqual(calls.sort(), [
    "bong:ru",
    "bong:uk",
    "landing:ru",
    "landing:uk"
  ]);
  assert.equal(signals.size, 1);
  t.mock.timers.tick(11_999);
  await setImmediate();
  assert.equal(settled, false);
  t.mock.timers.tick(1);
  await rejected;
  assert.ok([...signals][0].aborted);
});
