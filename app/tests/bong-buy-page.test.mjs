import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { priceData, priceServer } from "./support/category-prices.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const { createTranslator } = appRequire("next-intl");

const LOCALES = ["uk", "ru"];
const messages = Object.fromEntries(
  LOCALES.map((locale) => [
    locale,
    JSON.parse(
      readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
    )
  ])
);

const NOINDEX = { index: false, follow: true };
const NOT_FOUND = new Error("NEXT_NOT_FOUND");

const { filterLandingPath, filterLandingRedirect } = createLoader({})(
  resolve(src, "utils/catalog/filterLanding.ts")
);
const { rolePriceRows, priceTableMonth } = createLoader({})(
  resolve(src, "utils/catalog/priceTable.ts")
);

const select = (field, value, operator = "in") => ({
  currentProduct: {
    bong: { [field]: { [operator]: operator === "in" ? [value] : value } }
  }
});

test("a single bong filter value that a landing fixes maps to that landing", () => {
  for (const [field, value, landing] of [
    ["material", "glass", "/bong/bonhy/sklyani"],
    ["material", "acrylic", "/bong/bonhy/akrylovi"],
    ["material", "silicone", "/bong/bonhy/sylikonovi"],
    ["height", "to20", "/bong/bonhy/do-20-sm"],
    ["height", "from21to35", "/bong/bonhy/21-35-sm"],
    ["height", "from36", "/bong/bonhy/vid-36-sm"],
    ["percolator", true, "/bong/bonhy/z-perkolyatorom"],
    ["percolator", "true", "/bong/bonhy/z-perkolyatorom"]
  ]) {
    assert.equal(
      filterLandingPath("/bong/bonhy", select(field, value)),
      landing,
      `${field}=${value}`
    );
    assert.equal(
      filterLandingPath("/bong/bonhy", select(field, value, "eq")),
      landing
    );
  }
  assert.equal(
    filterLandingPath("/bong/trubky", select("material", "wood")),
    "/bong/trubky/derevyani"
  );
});

test("a selection wider or narrower than one landing keeps its filter URL", () => {
  for (const [page, filters] of [
    ["/bong/bonhy", {}],
    ["/bong/bonhy", select("percolator", false)],
    ["/bong/bonhy", select("iceNotches", true)],
    ["/bong/bonhy", select("jointSize", "j18")],
    ["/bong/bonhy", select("material", "wood")],
    [
      "/bong/bonhy",
      { currentProduct: { bong: { material: { in: ["glass", "acrylic"] } } } }
    ],
    [
      "/bong/bonhy",
      {
        currentProduct: {
          bong: { material: { in: ["glass"] }, height: { in: ["to20"] } }
        }
      }
    ],
    [
      "/bong/bonhy",
      { ...select("material", "glass"), price: { between: [0, 900] } }
    ],
    [
      "/bong/bonhy",
      { ...select("material", "glass"), brand: { slug: { in: ["boost"] } } }
    ],
    ["/bong/hryndery", select("material", "glass")],
    ["/bong", select("material", "glass")],
    ["/bong/bonhy/sklyani", select("height", "to20")],
    ["/bong/bonhy/boost", select("material", "glass")],
    ["/hookah", select("material", "glass")]
  ])
    assert.equal(
      filterLandingPath(page, filters),
      null,
      JSON.stringify(filters)
    );
});

test("a filtered type URL equal to a landing redirects there with its other parameters", () => {
  for (const page of [undefined, "1", "0", "-2", "bad", ["999", "1"]]) {
    assert.equal(
      filterLandingRedirect("uk", "/bong/bonhy", {
        "currentProduct.bong.material.in": "glass",
        sort: "cheap",
        utm_source: ["first", "second"],
        page
      }),
      "/uk/bong/bonhy/sklyani?sort=cheap&utm_source=first&utm_source=second"
    );
  }
  assert.equal(
    filterLandingRedirect("ru", "/bong/bonhy", {
      "currentProduct.bong.percolator.in": ["false", "true"]
    }),
    "/ru/bong/bonhy/z-perkolyatorom"
  );
  assert.equal(
    filterLandingRedirect("uk", "/bong/bonhy", {
      "currentProduct.bong.material.in": "glass,acrylic"
    }),
    null
  );
  assert.equal(
    filterLandingRedirect("uk", "/bong/bonhy", { sort: "cheap" }),
    null
  );
});

const loadRobots = (calls) =>
  createLoader({
    "@/lib/server": {
      cachedQuery: async (request) => {
        calls.push(request);
        return {
          data: {
            products: {
              data: [],
              meta: {
                pagination: { page: 1, pageSize: 24, pageCount: 2, total: 30 }
              }
            }
          }
        };
      }
    }
  })(resolve(src, "lib/listingRobots.ts"));

test("filtered bong listings are noindex, follow without reading the list", async () => {
  const calls = [];
  const { getListingRobots } = loadRobots(calls);
  for (const searchParams of [
    { "currentProduct.bong.material.in": "glass,acrylic" },
    { "price.between": "0,900" },
    { "currentProduct.bong.iceNotches.in": "true", sort: "cheap" }
  ])
    assert.deepEqual(
      await getListingRobots({
        locale: "uk",
        category: "bong",
        type: "bonhy",
        searchParams
      }),
      NOINDEX
    );
  assert.equal(calls.length, 0);
  assert.equal(
    await getListingRobots({
      locale: "uk",
      category: "bong",
      type: "bonhy",
      searchParams: { sort: "cheap", page: "2" }
    }),
    undefined
  );
  assert.equal(
    await getListingRobots({
      locale: "uk",
      category: "hookah",
      searchParams: { "price.between": "0,900" }
    }),
    undefined,
    "other categories keep their rule"
  );
});

const relation = (attributes) => ({ data: { attributes } });
const bong = (id, overrides = {}) => ({
  id: String(id),
  attributes: {
    name: `Bong ${id}`,
    compositeId: `${id}-bong-${id}`,
    price: 100 * id,
    discount: 0,
    numberOf: 5,
    likes: 0,
    category: relation({ name: "bong" }),
    type: relation({ slugType: "bonhy" }),
    brand: relation({ name: "Boost", slug: "boost" }),
    ...overrides
  }
});

test("price rows take one in-stock product per role and skip a role without one", () => {
  const rows = rolePriceRows("uk", [
    { role: "cheapest", products: [bong(1, { numberOf: 0 }), bong(2)] },
    { role: "popular", products: [bong(2), bong(3)] },
    { role: "percolator", products: [] },
    { role: "ice", products: [bong(2), bong(3), bong(4)] },
    { role: "premium", products: null }
  ]);
  assert.deepEqual(
    rows.map(({ role, href, price }) => [role, href, price]),
    [
      ["cheapest", "/uk/bong/bonhy/boost/2-bong-2", 200],
      ["popular", "/uk/bong/bonhy/boost/3-bong-3", 300],
      ["ice", "/uk/bong/bonhy/boost/4-bong-4", 400]
    ]
  );
  assert.deepEqual(
    rolePriceRows("uk", [
      { role: "cheapest", products: [bong(1)] },
      { role: "popular", products: [bong(1)] }
    ]),
    [],
    "one model is no comparison"
  );
});

const ROLE_LISTS = {
  cheap: [bong(1, { numberOf: 0 }), bong(2), bong(3)],
  popular: [bong(3), bong(2)],
  percolator: [bong(3), bong(5)],
  iceNotches: [bong(6)],
  expensive: [bong(9), bong(8)]
};

const stub = (name) => {
  const component = () => null;
  Object.defineProperty(component, "name", { value: name });
  return component;
};
const Null = () => null;
const SectionText = stub("SectionText");
const PriceTable = stub("PriceTable");
const SectionArticles = stub("SectionArticles");
const ProductsPage = stub("ProductsPage");

const listName = (variables) => {
  if (variables.limit === 1 && variables.countFilters) return null;
  const filters = JSON.stringify(variables.filters ?? {});
  if (filters.includes("iceNotches")) return "iceNotches";
  if (filters.includes("percolator")) return "percolator";
  const sort = JSON.stringify(variables.sort);
  if (sort === '["price:asc","createdAt:desc"]') return "cheap";
  if (sort === '["price:desc","createdAt:desc"]') return "expensive";
  if (sort === '["likes:desc","createdAt:desc"]') return "popular";
  return null;
};

const loadTypePage = (requests) =>
  createLoader({
    "@/componets/molecules/Head": { Head: Null },
    "@/componets/molecules/Breadcrumb": { Breadcrumb: Null },
    "@/componets/organisms/CityMenu": { CityMenu: Null },
    "@/componets/organisms/SectionFAQ": { SectionFAQ: Null },
    "@/componets/organisms/SectionText": { SectionText },
    "@/componets/organisms/PriceTable": { PriceTable },
    "@/componets/organisms/SectionArticles": { SectionArticles },
    "@/componets/pages/ProductsPage": { ProductsPage },
    "next-intl/server": {
      getMessages: async ({ locale }) => messages[locale],
      getTranslations: async ({ locale, namespace }) =>
        createTranslator({ locale, namespace, messages: messages[locale] })
    },
    "next/navigation": {
      notFound: () => {
        throw NOT_FOUND;
      },
      redirect: (url) => {
        throw Object.assign(new Error("NEXT_REDIRECT"), { url });
      }
    },
    "@/lib/landingCityLinks": { listingCityMenu: async () => undefined },
    "@/lib/server": {
      ...priceServer(({ variables }) => {
        requests.push(variables);
        return priceData();
      }),
      cachedQuery: async ({ variables = {} }) => {
        requests.push(variables);
        const name = listName(variables);
        return {
          data: {
            products: {
              data: name ? ROLE_LISTS[name] : [bong(7)],
              meta: {
                pagination: { page: 1, pageSize: 24, pageCount: 3, total: 60 }
              }
            },
            counted: {
              data: [],
              meta: {
                pagination: variables.countFilters
                  ? { page: 1, pageSize: 24, pageCount: 3, total: 60 }
                  : { page: 1, pageSize: 24, pageCount: 0, total: 0 }
              }
            },
            filters: { data: [] },
            brands: { data: [] },
            types: { data: [] }
          }
        };
      },
      getCachedQuery: async () => ({
        data: { brands: { data: [] } },
        loading: false
      })
    }
  })(resolve(src, "app/[locale]/bong/[type]/page.tsx"));

const children = (tree) =>
  [tree?.props?.children].flat(Infinity).filter(Boolean);
const roleReads = (requests) =>
  requests.filter((variables) => listName(variables) !== null);

for (const locale of LOCALES) {
  const texts = messages[locale].Bong.Types.bonhy.priceTable;

  test(`${locale} bongs page 1 shows prices by role and the bong articles`, async () => {
    const requests = [];
    const route = loadTypePage(requests);
    const tree = await route.default({
      params: { locale, type: "bonhy" },
      searchParams: {}
    });
    const text = children(tree).find(({ type }) => type === SectionText);
    const table = [text.props.children]
      .flat()
      .find((child) => child?.type === PriceTable);
    assert.ok(table, "the table sits with the bong texts");
    const { rows, caption, roleLabel, productLabel, priceLabel, formatPrice } =
      table.props;
    assert.deepEqual(
      rows.map(({ role, href }) => [role, href]),
      [
        [texts.roles.cheapest, `/${locale}/bong/bonhy/boost/2-bong-2`],
        [texts.roles.popular, `/${locale}/bong/bonhy/boost/3-bong-3`],
        [texts.roles.percolator, `/${locale}/bong/bonhy/boost/5-bong-5`],
        [texts.roles.ice, `/${locale}/bong/bonhy/boost/6-bong-6`],
        [texts.roles.premium, `/${locale}/bong/bonhy/boost/9-bong-9`]
      ]
    );
    assert.equal(
      caption,
      texts.caption.replace("{month}", priceTableMonth(locale))
    );
    assert.match(
      caption,
      locale === "uk"
        ? /^Ціни на бонги — актуально на /
        : /^Цены на бонги — актуально на /
    );
    assert.equal(roleLabel, texts.role);
    assert.equal(productLabel, texts.product);
    assert.equal(priceLabel, texts.price);
    assert.equal(formatPrice(1876), "1876 грн");

    const articles = children(tree).find(
      ({ type }) => type === SectionArticles
    );
    assert.deepEqual(articles.props, {
      locale,
      slugs: ["yak-vybraty-bonh", "yak-chystyty-bonh", "perkolyator-u-bonhu"]
    });
  });

  test(`${locale} later bongs pages and other bong types read no price table`, async () => {
    for (const [type, searchParams] of [
      ["bonhy", { page: "2" }],
      ["hryndery", {}]
    ]) {
      const requests = [];
      const tree = await loadTypePage(requests).default({
        params: { locale, type },
        searchParams
      });
      const text = children(tree).find(({ type }) => type === SectionText);
      const table = [text?.props.children]
        .flat()
        .find((child) => child?.type === PriceTable);
      assert.equal(table, undefined, type);
      assert.equal(
        roleReads(requests).length,
        0,
        `${type} ${JSON.stringify(searchParams)}`
      );
      if (type === "bonhy")
        assert.equal(
          children(tree).some(({ type }) => type === SectionArticles),
          false
        );
    }
  });

  test(`${locale} a bongs URL filtered to one landing redirects to it`, async () => {
    await assert.rejects(
      loadTypePage([]).default({
        params: { locale, type: "bonhy" },
        searchParams: { "currentProduct.bong.height.in": "to20", sort: "new" }
      }),
      ({ url }) => url === `/${locale}/bong/bonhy/do-20-sm?sort=new`
    );
  });

  test(`${locale} a landing filter keeps the requested page and sort on later pages`, async () => {
    const requests = [];
    const tree = await loadTypePage(requests).default({
      params: { locale, type: "bonhy" },
      searchParams: {
        "currentProduct.bong.material.in": "glass",
        page: ["999", "2"],
        sort: "cheap"
      }
    });
    const list = children(tree).find(({ type }) => type === ProductsPage);
    assert.equal(list.props.initialList.pagination.page, 2);
    const read = requests.find(({ start }) => start === 48);
    assert.deepEqual(read.filters.and[0].currentProduct.bong.material, {
      in: ["glass"]
    });
    assert.equal(read.sort[0], "price:asc");
  });

  test(`${locale} a landing filter cannot redirect a page past the end`, async () => {
    for (const page of ["999", ["1", "3"], "10000", "9".repeat(420)]) {
      await assert.rejects(
        loadTypePage([]).default({
          params: { locale, type: "bonhy" },
          searchParams: { "currentProduct.bong.material.in": "glass", page }
        }),
        (error) => error === NOT_FOUND,
        String(page)
      );
    }
  });
}
