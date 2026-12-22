import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";
import { renderProductsPage } from "./support/products-page.mjs";

const React = appRequire("react");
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

const loadTotals = (fetchCatalogData) =>
  loadSource("lib/bongTotals.ts", { "@/lib/server": { fetchCatalogData } });

const signal = new AbortController().signal;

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

test("totals are read in one query", async () => {
  const calls = [];
  const { fetchBongTotals } = loadTotals(async (query, variables, abort) => {
    calls.push({ variables, abort });
    return totalsAnswer({ t0: 3, l1: 2 });
  });
  const totals = await fetchBongTotals("ru", signal);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].variables.locale, "ru");
  assert.equal(calls[0].abort, signal);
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
  const { fetchBongTotals, EMPTY_BONG_TOTALS } = loadTotals(async () => {
    throw rejection();
  });
  assert.equal(await fetchBongTotals("uk", signal), EMPTY_BONG_TOTALS);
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

test("other totals failures are thrown", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const broken = new Error("fetch failed");
  const { fetchBongTotals } = loadTotals(async () => {
    throw broken;
  });
  await assert.rejects(
    fetchBongTotals("uk", signal),
    (thrown) => thrown === broken
  );
  assert.equal(warn.mock.callCount(), 0);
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
  const { fetchBongTotals } = loadTotals(async () => ({
    ...totalsAnswer(),
    l9: null
  }));
  await assert.rejects(fetchBongTotals("uk", signal), /incomplete/);
});

test("hub types keep the section order and drop types without a route", () => {
  const { bongHubTypes } = loadSource("lib/bongNav.ts");
  const type = (slugType) => ({ id: slugType, attributes: { slugType } });
  assert.deepEqual(
    bongHubTypes([
      type("papir-ta-konusy"),
      type("chasha"),
      type("bonhy"),
      type("trubky")
    ]).map(({ attributes }) => attributes.slugType),
    ["bonhy", "trubky", "papir-ta-konusy"]
  );
  assert.deepEqual(bongHubTypes([]), []);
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
  const breadcrumbs = {
    label: "Breadcrumb",
    items: [{ name: "Бонги", path: "/bong/bonhy" }]
  };
  const { listPageHeading } = loadSource("lib/listPageText.ts");
  assert.equal(
    await listPageHeading("uk", { page: "3" }, "Бонги", breadcrumbs),
    "Бонги — стор. 3"
  );
  assert.equal(
    await listPageHeading("ru", { page: "3" }, "Бонги", breadcrumbs),
    "Бонги — стр. 3"
  );
  for (const searchParams of [
    { page: "3", sort: "cheap" },
    { page: "3", "price.between": "1,2" },
    { page: "1" },
    {},
    undefined
  ]) {
    assert.equal(
      await listPageHeading("uk", searchParams, "Бонги", breadcrumbs),
      "Бонги",
      breadcrumbs
    );
  }
  assert.equal(
    await listPageHeading(
      "uk",
      { page: "3", sort: "price-asc" },
      "Бонги",
      breadcrumbs
    ),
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
    [renderProductsPage(ProductsPage, props).props.children].flat(Infinity);
  return { childrenOf, Typography, DynamicLinkListList };
};

test("a products page without a list shows its heading and no links", () => {
  const { childrenOf, Typography, DynamicLinkListList } = loadProductsPage();
  const children = childrenOf({
    label: "Bongs",
    category: "bong",
    type: "bonhy",
    list: null
  });
  assert.equal(children[0].type, Typography);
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
