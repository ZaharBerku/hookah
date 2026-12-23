import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const RANGE = "RANGE_QUERY";
const DEFAULT = "DEFAULT_QUERY";
const stubs = {
  "@/query/schema": {
    GET_PRODUCTS_QUERY: DEFAULT,
    GET_PRODUCTS_RANGE_QUERY: RANGE
  }
};
const { fetchProductPage, listSplit, PAGE_SIZE } = createLoader(stubs)(
  resolve(src, "utils/catalog/productPage.ts")
);

const stockOf = new Map();
const matches = (name, filter) => {
  if (filter.and) return filter.and.every((part) => matches(name, part));
  if (filter.or) return filter.or.some((part) => matches(name, part));
  if (filter.not) return !matches(name, filter.not);
  if (filter.name?.startsWith) return name.startsWith(filter.name.startsWith);
  const stock = stockOf.has(name) ? stockOf.get(name) : 10;
  if (filter.numberOf?.lte !== undefined)
    return stock !== null && stock <= filter.numberOf.lte;
  if (filter.numberOf?.null) return stock === null;
  return true;
};

// Strapi's default order puts high-stock shafts first.
const catalog = [
  ...Array.from({ length: 60 }, (_, i) => `Шахта кальяну Karma ${i}`),
  ...Array.from(
    { length: 5 },
    (_, i) => `Кальян Yahya ${i} (шахта у комплекті)`
  ),
  ...Array.from({ length: 88 }, (_, i) => `Кальян Yahya ${i + 5}`)
];

const relation = (attributes) => ({ data: { attributes } });
const CARD_FIELDS = {
  category: relation({ name: "hookah" }),
  brand: relation({ slug: "karma" }),
  previewImage: relation({ url: "/image.webp" })
};

const fakeStrapi = (names) => {
  const calls = [];
  const run = async (query, variables) => {
    calls.push({ query, variables });
    assert.equal(query, RANGE);
    const stock = (name) => (stockOf.has(name) ? stockOf.get(name) : 10) ?? -1;
    const list = names
      .filter((name) => matches(name, variables.filters))
      .sort((a, b) => stock(b) - stock(a));
    const counted = names.filter((name) =>
      matches(name, variables.countFilters)
    );
    return {
      products: {
        data: list
          .slice(variables.start, variables.start + variables.limit)
          .map((name) => ({ name, attributes: CARD_FIELDS })),
        meta: { pagination: { total: list.length } }
      },
      counted: { meta: { pagination: { total: counted.length } } }
    };
  };
  return { calls, run };
};

const page = async (names, number, filters = {}) => {
  const strapi = fakeStrapi(names);
  const result = await fetchProductPage({
    run: strapi.run,
    locale: "uk",
    filters,
    page: number,
    pageSize: PAGE_SIZE,
    split: listSplit("hookah")
  });
  return { ...result, calls: strapi.calls };
};

test("hookahs come before shafts on the first page", async () => {
  const { products, pagination, calls } = await page(catalog, 1);
  assert.equal(products.length, PAGE_SIZE);
  assert.equal(products.filter(({ name }) => /^шахта/i.test(name)).length, 0);
  assert.deepEqual(pagination, {
    page: 1,
    pageSize: 48,
    pageCount: 4,
    total: 153
  });
  assert.equal(calls.length, 1);
});

test("every product appears once across pages, hookahs first", async () => {
  const seen = [];
  for (let number = 1; number <= 4; number++) {
    const { products } = await page(catalog, number);
    seen.push(...products.map(({ name }) => name));
  }
  assert.equal(seen.length, catalog.length);
  assert.equal(new Set(seen).size, catalog.length);
  const firstShaft = seen.findIndex((name) => name.startsWith("Шахта"));
  assert.equal(firstShaft, 93);
  assert.ok(seen.slice(firstShaft).every((name) => name.startsWith("Шахта")));
});

test("the page that crosses the boundary fills up with the first shafts", async () => {
  const { products, calls } = await page(catalog, 2);
  const names = products.map(({ name }) => name);
  assert.equal(names.filter((name) => !name.startsWith("Шахта")).length, 45);
  assert.deepEqual(names.slice(45), [
    "Шахта кальяну Karma 0",
    "Шахта кальяну Karma 1",
    "Шахта кальяну Karma 2"
  ]);
  assert.deepEqual(
    calls.map(({ variables: { start, limit } }) => [start, limit]),
    [
      [48, 48],
      [0, 3]
    ]
  );
});

test("a page deep in the shafts starts at the right offset", async () => {
  const { products, calls } = await page(catalog, 4);
  assert.deepEqual(
    products.map(({ name }) => name),
    Array.from({ length: 9 }, (_, i) => `Шахта кальяну Karma ${i + 51}`)
  );
  assert.deepEqual(calls[1].variables, {
    locale: "uk",
    filters: calls[0].variables.countFilters,
    countFilters: calls[0].variables.filters,
    start: 51,
    limit: 48
  });
});

test("Russian and lower-case shaft names count, a hookah naming its shaft does not", async () => {
  const names = [
    "шахта кальяна Gramm",
    "Шахта кальяна Karma",
    "Кальян Gipsy (шахта у комплекті)"
  ];
  const { products } = await page(names, 1);
  assert.deepEqual(
    products.map(({ name }) => name),
    [names[2], names[0], names[1]]
  );
});

test("sold-out hookahs follow the shafts in stock", async () => {
  const names = [
    "Кальян Aroma Charlie Чорний",
    "Кальян Aroma Charlie Білий",
    "Кальян Yahya",
    "Шахта кальяну Aroma Zulu"
  ];
  stockOf.set(names[0], 0);
  stockOf.set(names[1], null);
  try {
    const { products } = await page(names, 1);
    assert.deepEqual(
      products.map(({ name }) => name),
      [names[2], names[3], names[0], names[1]]
    );
  } finally {
    stockOf.clear();
  }
});

test("URL filters apply to both parts", async () => {
  const strapi = fakeStrapi(catalog);
  const filters = { price: { between: [1, 2] } };
  await fetchProductPage({
    run: strapi.run,
    locale: "ru",
    filters,
    pageSize: PAGE_SIZE,
    split: listSplit("hookah")
  });
  const { variables } = strapi.calls[0];
  assert.deepEqual(variables.filters.and[0], filters);
  assert.deepEqual(variables.countFilters.and[0], filters);
});

test("only the hookah category is split", async () => {
  for (const category of ["tobacco", "coal", "accessory", undefined]) {
    assert.equal(listSplit(category), undefined);
  }
  const calls = [];
  const meta = {
    pagination: { page: 2, pageCount: 3, pageSize: 48, total: 120 }
  };
  const result = await fetchProductPage({
    run: async (query, variables) => {
      calls.push({ query, variables });
      return { products: { data: [{ id: 1 }], meta } };
    },
    locale: "uk",
    filters: { a: 1 },
    page: 2,
    pageSize: 48
  });
  assert.deepEqual(calls, [
    {
      query: DEFAULT,
      variables: { locale: "uk", filters: { a: 1 }, page: 2, pageSize: 48 }
    }
  ]);
  assert.deepEqual(result, {
    products: [{ id: 1 }],
    pagination: meta.pagination
  });
});

test("an empty listing has no pages", async () => {
  const { products, pagination, calls } = await page([], 1);
  assert.deepEqual(products, []);
  assert.equal(pagination.pageCount, 0);
  assert.equal(calls.length, 1);
});

test("the public GraphQL route accepts the range query only with pages of at most 48", () => {
  const load = createLoader({});
  const { isAllowedGraphqlRequest } = load(
    resolve(src, "lib/graphqlAllowlist.ts")
  );
  const { GET_PRODUCTS_RANGE_QUERY } = load(resolve(src, "query/schema.ts"));
  const query = appRequire("graphql").print(GET_PRODUCTS_RANGE_QUERY);
  const variables = (overrides) => ({
    locale: "uk",
    filters: {},
    countFilters: {},
    start: 48,
    limit: 48,
    ...overrides
  });
  assert.equal(isAllowedGraphqlRequest(query, variables({})), true);
  assert.equal(isAllowedGraphqlRequest(query, variables({ limit: 24 })), true);
  for (const overrides of [
    { limit: 49 },
    { limit: 0 },
    { limit: "48" },
    { start: -1 },
    { start: 1.5 },
    { extra: 1 }
  ]) {
    assert.equal(isAllowedGraphqlRequest(query, variables(overrides)), false);
  }
});

test("the server-rendered hookah listing uses the split order", async () => {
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
    category: "hookah",
    brandSlug: "karma"
  });
  assert.equal(list.products.length, 48);
  assert.ok(list.products.every(({ name }) => name.startsWith("Кальян")));
  assert.equal(list.pagination.total, catalog.length);
  assert.equal(strapi.calls[0].query, RANGE);
  assert.deepEqual(strapi.calls[0].variables.filters.and[0].brand, {
    slug: { eq: "karma" }
  });
});
