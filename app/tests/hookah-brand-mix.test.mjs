import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const RANGE = "RANGE_QUERY";
const ORDER = "ORDER_QUERY";
const DEFAULT = "DEFAULT_QUERY";
const ORDER_LIMIT = 250;
const stubs = {
  "@/query/schema": {
    GET_PRODUCTS_QUERY: DEFAULT,
    GET_PRODUCTS_RANGE_QUERY: RANGE,
    GET_PRODUCTS_ORDER_QUERY: ORDER,
    PRODUCTS_ORDER_LIMIT: ORDER_LIMIT
  }
};
const load = createLoader(stubs);
const {
  PAGE_SIZE,
  fetchProductPage,
  listSplit,
  mixesBrands,
  roundRobinByBrand
} = load(resolve(src, "utils/catalog/productPage.ts"));
const { buildListFilters } = load(resolve(src, "utils/catalog/filters.ts"));

const product = (brand, name, stock = 10) => ({
  compositeId: `${brand}-${name}`.toLowerCase().replace(/\s+/g, "-"),
  brand,
  name,
  stock
});

const many = (brand, count, prefix = "Кальян") =>
  Array.from({ length: count }, (_, i) =>
    product(brand, `${prefix} ${brand} ${i}`)
  );

// Strapi's recommended order: stock first, then the catalog order (newest first).
const catalog = [
  product("yahya", "Кальян Yahya Elegance"),
  product("embery", "Кальян Embery MiniMONO"),
  ...many("hornet", 30),
  ...many("totem", 7),
  ...many("yahya", 6),
  ...many("storm", 12),
  ...many("karma", 20, "Шахта кальяну"),
  product("amotion", "Кальян Amotion Sold", 0),
  product("moze", "Кальян Moze Gone", null)
];

const matches = (item, filter) => {
  if (filter.and) return filter.and.every((part) => matches(item, part));
  if (filter.or) return filter.or.some((part) => matches(item, part));
  if (filter.not) return !matches(item, filter.not);
  if (filter.name?.startsWith) {
    return item.name.startsWith(filter.name.startsWith);
  }
  if (filter.compositeId?.in) {
    return filter.compositeId.in.includes(item.compositeId);
  }
  if (filter.numberOf?.lte !== undefined) {
    return item.stock !== null && item.stock <= filter.numberOf.lte;
  }
  if (filter.numberOf?.null) return item.stock === null;
  if (filter.brand?.slug?.eq) return item.brand === filter.brand.slug.eq;
  return true;
};

const card = (item) => ({
  id: item.compositeId,
  attributes: {
    name: item.name,
    compositeId: item.compositeId,
    numberOf: item.stock,
    category: { data: { attributes: { name: "hookah" } } },
    brand: { data: { attributes: { slug: item.brand } } }
  }
});

const fakeStrapi = (items, { dropCards = [], maxLimit = Infinity } = {}) => {
  const calls = [];
  const ordered = (filters) =>
    items
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => matches(item, filters))
      .sort(
        (a, b) =>
          (b.item.stock ?? -1) - (a.item.stock ?? -1) || a.index - b.index
      )
      .map(({ item }) => item);
  const run = async (query, variables) => {
    calls.push({ query, variables });
    assert.ok(query === RANGE || query === ORDER, `unexpected ${query}`);
    const list = ordered(variables.filters);
    const counted = items.filter((item) =>
      matches(item, variables.countFilters)
    ).length;
    const rows = list.slice(
      variables.start,
      variables.start + Math.min(variables.limit, maxLimit)
    );
    const data =
      query === ORDER
        ? rows.map(({ compositeId, brand }) => ({
            attributes: {
              compositeId,
              brand: { data: { attributes: { slug: brand } } }
            }
          }))
        : rows
            .filter(({ compositeId }) => !dropCards.includes(compositeId))
            .map(card);
    return {
      products: { data, meta: { pagination: { total: list.length } } },
      counted: { meta: { pagination: { total: counted } } }
    };
  };
  return { calls, run };
};

const plainFilters = buildListFilters({ category: "hookah" });

const page = async (items, number, options) => {
  const strapi = fakeStrapi(items, options);
  const result = await fetchProductPage({
    run: strapi.run,
    locale: "uk",
    filters: plainFilters,
    page: number,
    pageSize: PAGE_SIZE,
    split: listSplit("hookah"),
    mixBrands: true
  });
  return { ...result, calls: strapi.calls };
};

const brands = (products) =>
  products.map(({ attributes }) => attributes.brand.data.attributes.slug);
const names = (products) => products.map(({ attributes }) => attributes.name);

test("round-robin takes one product per brand each round and keeps each brand's order", () => {
  const items = ["a1", "a2", "a3", "b1", "c1", "c2", "a4", "b2"];
  assert.deepEqual(
    roundRobinByBrand(items, (item) => item[0]),
    ["a1", "b1", "c1", "a2", "b2", "c2", "a3", "a4"]
  );
  assert.deepEqual(
    roundRobinByBrand([], () => ""),
    []
  );
});

test("the first page of the plain hookah listing shows every brand in stock", async () => {
  const { products, pagination } = await page(catalog, 1);
  assert.equal(products.length, 48);
  assert.equal(new Set(brands(products)).size, 5);
  assert.deepEqual(brands(products).slice(0, 10), [
    "yahya",
    "embery",
    "hornet",
    "totem",
    "storm",
    "yahya",
    "hornet",
    "totem",
    "storm",
    "yahya"
  ]);
  assert.ok(
    brands(products)
      .slice(0, 24)
      .filter((b) => b === "hornet").length <= 6
  );
  assert.deepEqual(pagination, {
    page: 1,
    pageSize: 48,
    pageCount: 2,
    total: catalog.length
  });
});

test("every product appears once across pages: mixed hookahs, then shafts, then sold-out", async () => {
  const seen = [];
  for (let number = 1; number <= 2; number++) {
    seen.push(...(await page(catalog, number)).products);
  }
  const ids = seen.map(({ attributes }) => attributes.compositeId);
  assert.equal(ids.length, catalog.length);
  assert.equal(new Set(ids).size, catalog.length);

  const head = catalog.filter(
    (item) => item.stock > 0 && !item.name.startsWith("Шахта")
  );
  assert.deepEqual(
    ids.slice(0, head.length),
    roundRobinByBrand(head, (item) => item.brand).map((i) => i.compositeId)
  );
  assert.ok(
    names(seen)
      .slice(head.length, head.length + 20)
      .every((name) => name.startsWith("Шахта"))
  );
  assert.deepEqual(names(seen).slice(-2), [
    "Кальян Amotion Sold",
    "Кальян Moze Gone"
  ]);
  for (const brand of ["hornet", "yahya", "storm"]) {
    assert.deepEqual(
      seen
        .filter(
          ({ attributes }) => attributes.brand.data.attributes.slug === brand
        )
        .map(({ attributes }) => attributes.compositeId),
      catalog.filter((item) => item.brand === brand).map((i) => i.compositeId)
    );
  }
});

test("the page that crosses into the shafts continues the tail from its start", async () => {
  // 57 hookahs: page 2 holds the last 9, then all 20 shafts and the 2 sold-out ones.
  const { products, calls } = await page(catalog, 2);
  assert.equal(products.length, 31);
  assert.equal(names(products).filter((n) => n.startsWith("Шахта")).length, 20);
  assert.deepEqual(
    calls.map(({ query, variables: { start, limit } }) => [
      query,
      start,
      limit
    ]),
    [
      [ORDER, 0, ORDER_LIMIT],
      [RANGE, 0, 9],
      [RANGE, 0, 39]
    ]
  );
});

test("a page past the hookahs reads only the tail", async () => {
  const items = [...catalog, ...many("gramm", 60, "Шахта кальяну")];
  const { products, calls } = await page(items, 3);
  assert.deepEqual(names(products).slice(0, 5), [
    "Шахта кальяну gramm 19",
    "Шахта кальяну gramm 20",
    "Шахта кальяну gramm 21",
    "Шахта кальяну gramm 22",
    "Шахта кальяну gramm 23"
  ]);
  assert.deepEqual(
    calls.map(({ query, variables: { start, limit } }) => [
      query,
      start,
      limit
    ]),
    [
      [ORDER, 0, ORDER_LIMIT],
      [RANGE, 39, 48]
    ]
  );
});

test("the cards of a page are read by their ids among the hookahs in stock", async () => {
  const { calls } = await page(catalog, 1);
  const { filters, countFilters, start, limit } = calls[1].variables;
  assert.equal(calls[1].query, RANGE);
  assert.equal(start, 0);
  assert.equal(limit, 48);
  assert.deepEqual(filters, countFilters);
  assert.deepEqual(filters.and[0], calls[0].variables.filters);
  assert.equal(filters.and[1].compositeId.in.length, 48);
});

test("a card missing from its read leaves a gap without shifting the next page", async () => {
  const first = await page(catalog, 1);
  const dropped = first.products[3].attributes.compositeId;
  const short = await page(catalog, 1, { dropCards: [dropped] });
  assert.equal(short.products.length, 47);
  assert.deepEqual(
    short.products.map(({ attributes }) => attributes.compositeId),
    first.products
      .map(({ attributes }) => attributes.compositeId)
      .filter((id) => id !== dropped)
  );
  const second = await page(catalog, 2, { dropCards: [dropped] });
  assert.deepEqual(
    second.products.map(({ attributes }) => attributes.compositeId),
    (await page(catalog, 2)).products.map(
      ({ attributes }) => attributes.compositeId
    )
  );
});

test("a long list of hookahs is read in several order requests", async () => {
  const items = [...many("hornet", 280), ...many("yahya", 30)];
  const { products, calls } = await page(items, 1);
  assert.deepEqual(
    calls
      .filter(({ query }) => query === ORDER)
      .map(({ variables }) => variables.start),
    [0, 250]
  );
  assert.deepEqual(brands(products).slice(0, 4), [
    "hornet",
    "yahya",
    "hornet",
    "yahya"
  ]);
  const last = await page(items, 7);
  assert.deepEqual(
    names(last.products),
    Array.from({ length: 22 }, (_, i) => `Кальян hornet ${i + 258}`)
  );
});

test("only the plain hookah listing in the recommended order mixes brands", () => {
  assert.equal(mixesBrands("hookah", "recommended", plainFilters), true);
  for (const sort of ["cheap", "expensive", "new", "popular"]) {
    assert.equal(mixesBrands("hookah", sort, plainFilters), false);
  }
  assert.equal(
    mixesBrands(
      "hookah",
      "recommended",
      buildListFilters({ category: "hookah", brandSlug: "hornet" })
    ),
    false
  );
  assert.equal(
    mixesBrands(
      "hookah",
      "recommended",
      buildListFilters({
        category: "hookah",
        urlFilters: { price: { between: [1, 2] } }
      })
    ),
    false
  );
  assert.equal(
    mixesBrands(
      "hookah",
      "recommended",
      buildListFilters({
        category: "hookah",
        landing: { field: "price", operator: "lte", value: 1500 }
      })
    ),
    false
  );
  for (const category of ["tobacco", "coal", "accessory", "bong", "pod"]) {
    assert.equal(
      mixesBrands(category, "recommended", buildListFilters({ category })),
      false
    );
  }
});

test("other sorts of the hookah listing keep Strapi's order", async () => {
  const strapi = fakeStrapi(catalog);
  const result = await fetchProductPage({
    run: strapi.run,
    locale: "uk",
    filters: plainFilters,
    page: 1,
    pageSize: PAGE_SIZE,
    split: listSplit("hookah"),
    sort: "cheap"
  });
  assert.ok(strapi.calls.every(({ query }) => query === RANGE));
  assert.deepEqual(brands(result.products).slice(0, 3), [
    "yahya",
    "embery",
    "hornet"
  ]);
  assert.deepEqual(
    brands(result.products).slice(2, 32),
    Array(30).fill("hornet")
  );
  assert.deepEqual(
    brands(result.products).slice(32, 39),
    Array(7).fill("totem")
  );
});

const serverList = async (route, searchParams) => {
  const strapi = fakeStrapi(catalog);
  const { getInitialProductList } = createLoader({
    ...stubs,
    "@/lib/server": {
      cachedQuery: async ({ query, variables }) => ({
        data: await strapi.run(query, variables)
      })
    }
  })(resolve(src, "lib/productList.ts"));
  const list = await getInitialProductList({
    locale: "uk",
    searchParams,
    ...route
  });
  return { list, calls: strapi.calls };
};

test("the server-rendered hookah listing and its page 2 follow the mixed order", async () => {
  const first = await serverList({ category: "hookah" }, {});
  const second = await serverList({ category: "hookah" }, { page: "2" });
  assert.equal(first.calls[0].query, ORDER);
  const client = await page(catalog, 2);
  assert.deepEqual(names(second.list.products), names(client.products));
  assert.deepEqual(
    names(first.list.products),
    names((await page(catalog, 1)).products)
  );
});

test("the server-rendered hookah listing keeps Strapi's order when sorted or filtered", async () => {
  for (const [route, searchParams] of [
    [{ category: "hookah" }, { sort: "new" }],
    [{ category: "hookah" }, { "price.lte": "1500" }],
    [{ category: "hookah", brandSlug: "hornet" }, {}]
  ]) {
    const { calls } = await serverList(route, searchParams);
    assert.ok(calls.every(({ query }) => query === RANGE));
  }
});

test("the public GraphQL route accepts the order query up to Strapi's limit", () => {
  const real = createLoader({});
  const { isAllowedGraphqlRequest } = real(
    resolve(src, "lib/graphqlAllowlist.ts")
  );
  const { GET_PRODUCTS_ORDER_QUERY, PRODUCTS_ORDER_LIMIT } = real(
    resolve(src, "query/schema.ts")
  );
  const query = appRequire("graphql").print(GET_PRODUCTS_ORDER_QUERY);
  const { splitFilters } = real(resolve(src, "utils/catalog/productPage.ts"));
  const { head, tail } = splitFilters(plainFilters, listSplit("hookah"));
  const variables = (overrides) => ({
    locale: "uk",
    filters: JSON.parse(JSON.stringify(head)),
    countFilters: JSON.parse(JSON.stringify(tail)),
    start: 0,
    limit: PRODUCTS_ORDER_LIMIT,
    ...overrides
  });
  assert.equal(isAllowedGraphqlRequest(query, variables({})), true);
  for (const overrides of [
    { limit: PRODUCTS_ORDER_LIMIT + 1 },
    { limit: 0 },
    { start: -1 },
    { sort: ["price:asc"] },
    { extra: 1 },
    { locale: "en" },
    { filters: {} },
    { filters: { and: [{ price: { gt: 0 } }] } },
    { countFilters: head }
  ]) {
    assert.equal(isAllowedGraphqlRequest(query, variables(overrides)), false);
  }
});

test("a Strapi that caps pages below the order limit still yields the whole order", async () => {
  const items = [...many("hornet", 280), ...many("yahya", 30)];
  const capped = { maxLimit: 100 };
  const { calls } = await page(items, 1, capped);
  assert.deepEqual(
    calls
      .filter(({ query }) => query === ORDER)
      .map(({ variables }) => variables.start),
    [0, 100, 200, 300]
  );
  assert.deepEqual(
    names((await page(items, 13, capped)).products),
    names((await page(items, 13)).products)
  );
});

test("a product read twice across order chunks appears once", async () => {
  const items = [...many("hornet", 5), ...many("yahya", 5)];
  const strapi = fakeStrapi(items, { maxLimit: 4 });
  const run = async (query, variables) => {
    const result = await strapi.run(query, variables);
    if (query === ORDER && variables.start === 4) {
      result.products.data.unshift(result.products.data[0]);
    }
    return result;
  };
  const { products } = await fetchProductPage({
    run,
    locale: "uk",
    filters: plainFilters,
    page: 1,
    split: listSplit("hookah"),
    mixBrands: true
  });
  const seen = names(products);
  assert.equal(new Set(seen).size, seen.length);
});

test("an order chunk of only repeated rows ends the order read", async () => {
  const items = [...many("hornet", 5), ...many("yahya", 5)];
  const strapi = fakeStrapi(items, { maxLimit: 4 });
  let orderCalls = 0;
  const run = async (query, variables) => {
    if (query === ORDER) {
      orderCalls++;
      if (orderCalls > 20) throw new Error("The order read did not end");
      return strapi.run(query, { ...variables, start: 0 });
    }
    return strapi.run(query, variables);
  };
  const { products } = await fetchProductPage({
    run,
    locale: "uk",
    filters: plainFilters,
    page: 1,
    split: listSplit("hookah"),
    mixBrands: true
  });
  assert.equal(orderCalls, 2);
  const seen = names(products);
  assert.equal(new Set(seen).size, seen.length);
});

test("a stalled order read cannot turn a later page into an overrun", async () => {
  const strapi = fakeStrapi(many("hornet", 49), { maxLimit: 48 });
  await assert.rejects(
    fetchProductPage({
      run: (query, variables) => strapi.run(query, { ...variables, start: 0 }),
      locale: "uk",
      filters: plainFilters,
      page: 2,
      pageSize: PAGE_SIZE,
      split: listSplit("hookah"),
      mixBrands: true
    }),
    /incomplete product listing/
  );
  assert.equal(strapi.calls.length, 2);
});
