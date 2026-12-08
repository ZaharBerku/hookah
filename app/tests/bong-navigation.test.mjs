import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const { createTranslator } = appRequire("next-intl");
const { ApolloError } = appRequire("@apollo/client/errors");
const { print } = appRequire("graphql");

const messages = Object.fromEntries(
  ["uk", "ru"].map((locale) => [
    locale,
    JSON.parse(
      readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
    )
  ])
);

const nextIntlServer = {
  getMessages: async ({ locale }) => messages[locale],
  getTranslations: async ({ locale, namespace }) =>
    createTranslator({ locale, namespace, messages: messages[locale] })
};

const loadSource = (path, stubs = {}) =>
  createLoader({ "next-intl/server": nextIntlServer, ...stubs })(
    resolve(src, path)
  );

const totalOf = (total) => ({ meta: { pagination: { total } } });

const totalsAnswer = (totals = {}) =>
  Object.fromEntries(
    [
      ...Array.from({ length: 7 }, (_, index) => `t${index}`),
      ...Array.from({ length: 10 }, (_, index) => `l${index}`)
    ].map((alias) => [alias, totalOf(totals[alias] ?? 0)])
  );

const rejection = () =>
  new ApolloError({
    networkError: Object.assign(new Error("Response not successful"), {
      statusCode: 400,
      result: { errors: [{ extensions: { code: "BAD_USER_INPUT" } }] }
    })
  });

const loadTotals = (cachedQuery) =>
  loadSource("lib/bongTotals.ts", { "@/lib/server": { cachedQuery } });

const settled = (promise) => {
  const state = {};
  promise.then((value) => (state.value = value));
  return state;
};

test("one query counts every type and every landing", () => {
  const { BONG_TOTALS_QUERY } = loadSource("query/bong.ts");
  const query = print(BONG_TOTALS_QUERY);
  assert.equal(BONG_TOTALS_QUERY.definitions.length, 1);
  assert.match(query, /^query BongTotals\(\$locale: I18NLocaleCode!/);
  assert.equal(query.match(/products_connection\(/g).length, 17);
  const aliases = [
    ...Array.from({ length: 7 }, (_, index) => `t${index}`),
    ...Array.from({ length: 10 }, (_, index) => `l${index}`)
  ];
  for (const alias of aliases) {
    assert.match(query, new RegExp(`\\$${alias}: ProductFiltersInput`));
    assert.match(
      query,
      new RegExp(
        `\\b${alias}: products_connection\\(\\s*locale: \\$locale,?\\s*filters: \\$${alias},?\\s*pagination: \\{\\s*limit: 1\\s*\\}`
      )
    );
  }
});

test("the totals variables carry the listing filters", () => {
  const { bongTotalsVariables } = loadSource("query/bong.ts");
  const { buildListFilters } = loadSource("utils/catalog/filters.ts");
  const variables = bongTotalsVariables("uk");
  assert.equal(variables.locale, "uk");
  assert.equal(Object.keys(variables).length, 18);
  assert.deepEqual(
    variables.t1,
    buildListFilters({ category: "bong", type: "hryndery" })
  );
  assert.deepEqual(
    variables.l0,
    buildListFilters({
      category: "bong",
      type: "bonhy",
      landing: {
        field: "currentProduct.bong.material",
        operator: "eq",
        value: "glass"
      }
    })
  );
});

test("totals are read once through the catalog cache", async () => {
  const calls = [];
  const { loadBongTotals } = loadTotals(async (request) => {
    calls.push(request);
    return { data: totalsAnswer({ t0: 3, l1: 2 }) };
  });
  const totals = await loadBongTotals("ru");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].variables.locale, "ru");
  assert.equal(totals.types.bonhy, 3);
  assert.equal(totals.types.hryndery, 0);
  assert.equal(totals.landings["bonhy/akrylovi"], 2);
  assert.equal(totals.landings["bonhy/sklyani"], 0);
  assert.equal(totals.landings["trubky/sklyani"], 0);
  assert.equal(Object.keys(totals.types).length, 7);
  assert.equal(Object.keys(totals.landings).length, 10);
});

test("a rejected totals query counts nothing and says so once", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const { loadBongTotals, EMPTY_BONG_TOTALS } = loadTotals(async () => {
    throw rejection();
  });
  assert.equal(await loadBongTotals("uk"), EMPTY_BONG_TOTALS);
  assert.deepEqual(
    [
      ...Object.values(EMPTY_BONG_TOTALS.types),
      ...Object.values(EMPTY_BONG_TOTALS.landings)
    ],
    Array(17).fill(0)
  );
  assert.equal(warn.mock.callCount(), 1);
  assert.match(
    warn.mock.calls[0].arguments.join(" "),
    /bong totals .*uk.*status 400, code BAD_USER_INPUT/
  );
});

test("other totals failures are thrown unless the caller opts out", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const error = t.mock.method(console, "error", () => {});
  const broken = new Error("fetch failed");
  const { loadBongTotals, bongTotalsOrEmpty, EMPTY_BONG_TOTALS } = loadTotals(
    async () => {
      throw broken;
    }
  );
  await assert.rejects(loadBongTotals("uk"), (thrown) => thrown === broken);
  assert.equal(error.mock.callCount(), 0);
  assert.equal(await bongTotalsOrEmpty("ru"), EMPTY_BONG_TOTALS);
  assert.equal(error.mock.callCount(), 1);
  const [message, logged] = error.mock.calls[0].arguments;
  assert.match(message, /bong totals .*ru/);
  assert.equal(logged, broken);
  assert.equal(warn.mock.callCount(), 0);
});

test("a stalled totals read is given up on within the listing budget", async (t) => {
  const error = t.mock.method(console, "error", () => {});
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { bongTotalsOrEmpty, EMPTY_BONG_TOTALS } = loadTotals(
    () => new Promise(() => {})
  );
  const read = settled(bongTotalsOrEmpty("uk"));
  t.mock.timers.tick(39_999);
  await new Promise(setImmediate);
  assert.equal(read.value, undefined);
  t.mock.timers.tick(1);
  await new Promise(setImmediate);
  assert.equal(read.value, EMPTY_BONG_TOTALS);
  assert.equal(error.mock.callCount(), 1);
  assert.match(error.mock.calls[0].arguments.join(" "), /uk.*timed out/);
});

test("a filtered URL gives the totals read the short listing budget", async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const { bongTotalsOrEmpty, EMPTY_BONG_TOTALS } = loadTotals(
    () => new Promise(() => {})
  );
  const read = settled(bongTotalsOrEmpty("uk", { sort: "price-asc" }));
  t.mock.timers.tick(3000);
  await new Promise(setImmediate);
  assert.equal(read.value, EMPTY_BONG_TOTALS);
});

test("the shared empty totals cannot be changed", () => {
  const { EMPTY_BONG_TOTALS } = loadTotals(async () => ({}));
  for (const object of [
    EMPTY_BONG_TOTALS,
    EMPTY_BONG_TOTALS.types,
    EMPTY_BONG_TOTALS.landings
  ]) {
    assert.ok(Object.isFrozen(object));
  }
});

test("an incomplete totals answer is not read as zero", async () => {
  const { loadBongTotals } = loadTotals(async () => ({
    data: { ...totalsAnswer(), l9: null }
  }));
  await assert.rejects(loadBongTotals("uk"), /incomplete/);
});

test("landing chips list only landings with products, by group", async () => {
  const { landingChipGroups } = loadSource("lib/bongNav.ts");
  const groups = await landingChipGroups("uk", "bonhy", {
    types: {},
    landings: {
      "bonhy/do-20-sm": 1,
      "bonhy/sklyani": 4,
      "bonhy/akrylovi": 0,
      "trubky/sklyani": 3
    }
  });
  const names = messages.uk.Bong.Types.bonhy.Landings;
  assert.deepEqual(groups, [
    {
      group: "material",
      label: messages.uk.Bong.LandingGroups.material,
      items: [
        {
          slug: "sklyani",
          name: names.sklyani.name,
          href: "/uk/bong/bonhy/sklyani"
        }
      ]
    },
    {
      group: "height",
      label: messages.uk.Bong.LandingGroups.height,
      items: [
        {
          slug: "do-20-sm",
          name: names["do-20-sm"].name,
          href: "/uk/bong/bonhy/do-20-sm"
        }
      ]
    }
  ]);
});

test("landing chips keep the registry order inside a group", async () => {
  const { landingChipGroups } = loadSource("lib/bongNav.ts");
  const [material] = await landingChipGroups("ru", "bonhy", {
    types: {},
    landings: {
      "bonhy/keramichni": 1,
      "bonhy/sklyani": 1,
      "bonhy/akrylovi": 1
    }
  });
  assert.deepEqual(
    material.items.map(({ slug, href }) => [slug, href]),
    [
      ["sklyani", "/ru/bong/bonhy/sklyani"],
      ["akrylovi", "/ru/bong/bonhy/akrylovi"],
      ["keramichni", "/ru/bong/bonhy/keramichni"]
    ]
  );
});

test("a landing without a name message gets no chip", async () => {
  const uk = structuredClone(messages.uk);
  delete uk.Bong.Types.bonhy.Landings.sklyani.name;
  const { landingChipGroups } = loadSource("lib/bongNav.ts", {
    "next-intl/server": {
      ...nextIntlServer,
      getMessages: async () => uk
    }
  });
  assert.deepEqual(
    await landingChipGroups("uk", "bonhy", {
      types: {},
      landings: { "bonhy/sklyani": 4 }
    }),
    []
  );
});

test("there are no chips without products or landings", async () => {
  const { landingChipGroups } = loadSource("lib/bongNav.ts");
  const { EMPTY_BONG_TOTALS } = loadTotals(async () => ({}));
  assert.deepEqual(
    await landingChipGroups("uk", "bonhy", EMPTY_BONG_TOTALS),
    []
  );
  assert.deepEqual(
    await landingChipGroups("uk", "hryndery", {
      types: {},
      landings: { "bonhy/sklyani": 4, "hryndery/sklyani": 4 }
    }),
    []
  );
});

test("pipe landing chips count only pipe landings", async () => {
  const { landingChipGroups } = loadSource("lib/bongNav.ts");
  const names = messages.ru.Bong.Types.trubky.Landings;
  assert.deepEqual(
    await landingChipGroups("ru", "trubky", {
      types: {},
      landings: {
        "bonhy/sklyani": 4,
        "trubky/sklyani": 0,
        "trubky/derevyani": 2
      }
    }),
    [
      {
        group: "material",
        label: messages.ru.Bong.LandingGroups.material,
        items: [
          {
            slug: "derevyani",
            name: names.derevyani.name,
            href: "/ru/bong/trubky/derevyani"
          }
        ]
      }
    ]
  );
});

test("the chips label is the type's own when it has one", async () => {
  const { landingChipsLabel } = loadSource("lib/bongNav.ts");
  assert.equal(
    await landingChipsLabel("uk", "trubky"),
    messages.uk.Bong.Types.trubky.landingsLabel
  );
  assert.equal(
    await landingChipsLabel("ru", "bonhy"),
    messages.ru.Bong.landingsLabel
  );
});

test("type tiles show only types with products and their count", async () => {
  const { bongTypeTiles } = loadSource("lib/bongNav.ts");
  assert.deepEqual(
    await bongTypeTiles("ru", {
      types: { bonhy: 2, hryndery: 0 },
      landings: {}
    }),
    [
      {
        slug: "bonhy",
        name: messages.ru.Breadcrumb.bonhy,
        href: "/ru/bong/bonhy",
        countText: "2 товара"
      }
    ]
  );
  const tiles = await bongTypeTiles("uk", {
    types: { vaporaizery: 2, "papir-ta-konusy": 5, trubky: 1 },
    landings: {}
  });
  assert.deepEqual(
    tiles.map(({ slug, countText }) => [slug, countText]),
    [
      ["trubky", "1 товар"],
      ["papir-ta-konusy", "5 товарів"],
      ["vaporaizery", "2 товари"]
    ]
  );
});

const CHIPS = "componets/molecules/LandingChips/index.tsx";
const TILES = "componets/molecules/BongTypeTiles/index.tsx";

test("landing chips are plain server-rendered links", () => {
  const { LandingChips } = loadSource(CHIPS);
  const html = renderToStaticMarkup(
    LandingChips({
      label: "Landings",
      groups: [
        {
          group: "material",
          label: "Material",
          items: [
            { slug: "sklyani", name: "Glass", href: "/uk/bong/bonhy/sklyani" }
          ]
        }
      ]
    })
  );
  assert.match(html, /^<nav aria-label="Landings"/);
  assert.match(html, /<a href="\/uk\/bong\/bonhy\/sklyani"[^>]*>Glass<\/a>/);
  assert.match(html, />Material</);
  assert.equal(LandingChips({ label: "Landings", groups: [] }), null);
});

test("type tiles are plain server-rendered links", () => {
  const { BongTypeTiles } = loadSource(TILES);
  const html = renderToStaticMarkup(
    BongTypeTiles({
      label: "Types",
      tiles: [
        {
          slug: "bonhy",
          name: "Bongs",
          href: "/uk/bong/bonhy",
          countText: "2 items"
        }
      ]
    })
  );
  assert.match(html, /^<nav aria-label="Types"/);
  assert.match(html, /<a href="\/uk\/bong\/bonhy"/);
  assert.match(html, /Bongs/);
  assert.match(html, /2 items/);
  assert.equal(BongTypeTiles({ label: "Types", tiles: [] }), null);
});

test("chips and tiles add no client code", () => {
  for (const path of [CHIPS, TILES]) {
    const source = readFileSync(resolve(src, path), "utf8");
    assert.doesNotMatch(
      source,
      /use client|useState|useEffect|next\/link|@\/utils\/navigation/,
      path
    );
  }
});

test("FAQ structured data carries the answers as plain text", () => {
  const { faqPageJsonLd } = loadSource("utils/seo/faqJsonLd.ts");
  assert.deepEqual(
    faqPageJsonLd([
      { title: "Q", subtitle: "See [delivery](/uk/delivery-payment)." }
    ]),
    {
      "@context": "https://schema.org",
      "@type": "FAQPage",
      mainEntity: [
        {
          "@type": "Question",
          name: "Q",
          acceptedAnswer: { "@type": "Answer", text: "See delivery." }
        }
      ]
    }
  );
  assert.equal(faqPageJsonLd([]), null);
  assert.equal(faqPageJsonLd(undefined), null);
  assert.equal(faqPageJsonLd("Bong.faq"), null);
});

test("FAQ structured data skips entries without a question and an answer", () => {
  const { faqPageJsonLd } = loadSource("utils/seo/faqJsonLd.ts");
  const broken = [
    null,
    "Q",
    {},
    { title: "Q" },
    { subtitle: "A" },
    { title: 1, subtitle: "A" },
    { title: "Q", subtitle: ["A"] }
  ];
  assert.deepEqual(
    faqPageJsonLd([...broken, { title: "Q", subtitle: "A" }]).mainEntity,
    [
      {
        "@type": "Question",
        name: "Q",
        acceptedAnswer: { "@type": "Answer", text: "A" }
      }
    ]
  );
  assert.equal(faqPageJsonLd(broken), null);
});

test("only a clean later page gets a numbered heading", async () => {
  const { listPageHeading } = loadSource("lib/listPageText.ts");
  assert.equal(
    await listPageHeading("uk", { page: "3" }, "Бонги"),
    "Бонги — стор. 3"
  );
  assert.equal(
    await listPageHeading("ru", { page: "3" }, "Бонги"),
    "Бонги — стр. 3"
  );
  for (const searchParams of [
    { page: "3", sort: "cheap" },
    { page: "3", "price.between": "1,2" },
    { page: "1" },
    {},
    undefined
  ]) {
    assert.equal(await listPageHeading("uk", searchParams, "Бонги"), "Бонги");
  }
  assert.equal(
    await listPageHeading("uk", { page: "3", sort: "price-asc" }, "Бонги"),
    "Бонги — стор. 3"
  );
});

const loadProductsPage = () => {
  const Typography = () => null;
  const DynamicLinkListList = () => null;
  const { ProductsPage } = loadSource("componets/pages/ProductsPage.tsx", {
    react: {
      ...React,
      useState: (initial) => [
        typeof initial === "function" ? initial() : initial,
        () => {}
      ],
      useEffect: () => {},
      useLayoutEffect: () => {},
      useRef: (current) => ({ current }),
      useCallback: (fn) => fn
    },
    "@/componets/atoms": { Typography },
    "@/componets/molecules": { DynamicLinkListList },
    "@/componets/organisms": {
      Cards: () => null,
      ProductSection: () => null,
      WrapperProductWithFilter: () => null
    },
    "react-hot-toast": { error: () => {} },
    "next-intl": { useLocale: () => "uk" },
    "next/navigation": { useSearchParams: () => new URLSearchParams() },
    "@/hooks": {
      useGetAllSearchParams: () => ({}),
      useProductListCache: () => ({
        updateCache: () => {},
        invalidateCache: () => {},
        getCacheKey: () => ""
      })
    },
    "@/hooks/useListPage": { useListPage: () => 1 },
    "@/hooks/usePageHref": { usePageHref: () => () => "" },
    "@/hooks/useRunQuery": { useRunQuery: () => async () => ({}) },
    "@/utils/helpers": { getLocale: ({ locale }) => locale }
  });
  const childrenOf = (props) =>
    [ProductsPage(props).props.children.type(props).props.children].flat(
      Infinity
    );
  return { childrenOf, Typography, DynamicLinkListList };
};

test("a products page can put links under its heading without a list", () => {
  const { childrenOf, Typography, DynamicLinkListList } = loadProductsPage();
  const beforeList = React.createElement("b", null, "x");
  const children = childrenOf({
    label: "Bongs",
    category: "bong",
    type: "bonhy",
    list: null,
    beforeList
  });
  assert.equal(children[0].type, Typography);
  assert.equal(children[1], beforeList);
  assert.equal(
    children.some((child) => child?.type === DynamicLinkListList),
    false
  );
});

test("a products page with a list still renders it", () => {
  const { childrenOf, DynamicLinkListList } = loadProductsPage();
  for (const list of [[], undefined]) {
    const children = childrenOf({ label: "Bongs", category: "bong", list });
    assert.equal(
      children.filter((child) => child?.type === DynamicLinkListList).length,
      1
    );
  }
});
