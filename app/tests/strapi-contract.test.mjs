import { parse, print } from "graphql";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { load, src } from "./helpers/load-ts.mjs";
import {
  compareShapes,
  compareValues,
  describe,
  emptyRoots,
  toV4
} from "./strapi-contract/contract.mjs";
import {
  DISCOVERY_PAGE_SIZE,
  discoverVariables,
  fetchAllRows
} from "./strapi-contract/discover.mjs";
import { priceQuery } from "./support/category-prices.mjs";

const schema = load(resolve(src, "query/schema.ts"));

const document = parse(`
  fragment ProductAttributes on Product {
    id
    attributes {
      name
      details
      brand { data { attributes { slug } } }
    }
  }
  query Products {
    products: products_connection {
      data {
        ...ProductAttributes
        attributes { gallery: gallery_connection { data { attributes { url } } } }
      }
      meta { pagination { total } }
    }
    counted: products_connection { meta { pagination { total } } }
  }
`);

const product = (overrides = {}) => ({
  id: "1",
  attributes: {
    name: "Alpha",
    details: [{ label: "Weight", value: "100 g" }],
    brand: { data: { attributes: { slug: "alpha" } } },
    gallery: { data: [{ attributes: { url: "/a.png" } }] },
    ...overrides
  }
});

const response = (...rows) => ({
  products: { data: rows, meta: { pagination: { total: rows.length } } },
  counted: { meta: { pagination: { total: 0 } } }
});

const compare = (v4, v5, options) => {
  const a = describe(document, v4, options);
  const b = describe(document, v5, options);
  return {
    shapes: compareShapes(a.shape, b.shape),
    values: compareValues(a.values, b.values)
  };
};

test("JSON scalars are compared as one value, not as a shape", () => {
  const { shapes, values } = compare(
    response(product()),
    response(product({ details: { unexpected: { nested: 1 } } }))
  );
  assert.deepEqual(shapes.conflicts, []);
  assert.deepEqual(
    values.map((v) => v.path),
    [
      "products.data[0].attributes.details",
      "products.data[0].attributes.details"
    ]
  );
});

test("null in a nullable field is not a shape difference", () => {
  const { shapes } = compare(
    response(product({ name: null }), product()),
    response(product(), product({ name: null }))
  );
  assert.deepEqual(shapes.conflicts, []);
});

test("an empty to-one relation is the same value in both spellings", () => {
  const { shapes, values } = compare(
    response(product({ brand: { data: null } })),
    response(product({ brand: null }))
  );
  assert.deepEqual(shapes.conflicts, []);
  assert.deepEqual(values, []);
});

test("a lost relation is a value difference", () => {
  const { values } = compare(
    response(product()),
    response(product({ brand: null }))
  );
  assert.deepEqual(
    values.map((v) => `${v.side} ${v.line}`),
    [
      'v4 products.data[0].attributes.brand.data.attributes.slug="alpha"',
      "v5 products.data[0].attributes.brand=null"
    ]
  );
});

test("list order and length are part of the values", () => {
  const a = product();
  const b = product({ name: "Beta" });
  assert.notDeepEqual(compare(response(a, b), response(b, a)).values, []);
  assert.ok(
    compare(response(a, b), response(a)).values.some(
      (v) => v.line === "products.data#=2"
    )
  );
});

test("ids are compared unless ignored", () => {
  const moved = { ...product(), id: "9" };
  assert.equal(compare(response(product()), response(moved)).values.length, 2);
  assert.deepEqual(
    compare(response(product()), response(moved), { ignoreIds: true }).values,
    []
  );
});

test("an object returned where v4 returned a list is a shape conflict", () => {
  const wrong = response(product());
  wrong.products.data = product();
  const { shapes } = compare(response(product()), wrong);
  assert.deepEqual(shapes.conflicts, ["products.data: v4 list, v5 object"]);
});

test("a root that selects data must return rows", () => {
  assert.deepEqual(emptyRoots(document, response()), ["products"]);
  assert.deepEqual(emptyRoots(document, response(product())), []);
  assert.deepEqual(emptyRoots(document, { products: null, counted: null }), [
    "products",
    "counted"
  ]);
});

test("toV4 restores the Strapi 4 spelling", () => {
  const printed = print(
    toV4(
      parse(`
        fragment P on Product { attributes { name } }
        query { products: products_connection { data { ...P } }
                orders: orders_connection(filters: { orderStatus: { eq: "new" } }) {
                  data { id attributes { status: orderStatus } }
                } }
      `)
    )
  );
  assert.match(printed, /fragment P on ProductEntity/);
  assert.match(printed, /\bproducts \{/);
  assert.match(
    printed,
    /orders\(publicationState: PREVIEW, filters: \{status: \{eq: "new"\}\}\)/
  );
  assert.match(printed, /attributes \{\s+status\s+\}/);
  assert.doesNotMatch(printed, /_connection|orderStatus/);
});

const pagedServer = (total, cap = Infinity, reportedCap = cap) => {
  const calls = [];
  const run = async (_document, variables) => {
    calls.push(variables);
    const size = Math.min(variables.pageSize, cap);
    const start = (variables.page - 1) * size;
    const ids = Array.from(
      { length: Math.max(0, Math.min(size, total - start)) },
      (_, index) => ({ id: String(start + index + 1) })
    );
    return {
      brands: {
        data: ids,
        meta: {
          pagination: {
            total,
            pageSize: Math.min(variables.pageSize, reportedCap)
          }
        }
      }
    };
  };
  return { run, calls };
};

test("discovery pages through every row within the page size", async () => {
  const { run, calls } = pagedServer(2 * DISCOVERY_PAGE_SIZE + 3);
  const { rows, total } = await fetchAllRows(run, null, "brands", {
    locale: "uk"
  });
  assert.equal(total, 2 * DISCOVERY_PAGE_SIZE + 3);
  assert.equal(new Set(rows.map((row) => row.id)).size, total);
  assert.deepEqual(
    calls.map(({ page, pageSize, locale }) => [page, pageSize, locale]),
    [1, 2, 3].map((page) => [page, DISCOVERY_PAGE_SIZE, "uk"])
  );
  assert.ok(DISCOVERY_PAGE_SIZE <= 250);
});

test("discovery fails when the server caps the page size", async () => {
  for (const server of [
    pagedServer(DISCOVERY_PAGE_SIZE + 1, 40),
    pagedServer(DISCOVERY_PAGE_SIZE + 1, 40, Infinity)
  ]) {
    await assert.rejects(
      fetchAllRows(server.run, null, "brands"),
      /caps pagination/
    );
  }
  const empty = pagedServer(0);
  assert.deepEqual(await fetchAllRows(empty.run, null, "brands"), {
    rows: [],
    total: 0
  });
});

const catalogServer = (products) => async (document) => {
  const connection = (data) => ({
    data,
    meta: {
      pagination: { total: data.length, pageSize: DISCOVERY_PAGE_SIZE }
    }
  });
  const name = document.definitions[0].name.value;
  return {
    products: connection(name === "DiscoverProducts" ? products : []),
    brands: connection([]),
    types: connection([]),
    filters: connection([]),
    promocodes: connection([]),
    orders: connection([])
  };
};

const catalogProduct = (category, compositeId) => ({
  attributes: {
    compositeId,
    odId: 1,
    name: compositeId,
    category: { data: { attributes: { name: category } } },
    type: { data: { attributes: { slugType: "kind" } } },
    brand: { data: { attributes: { slug: "brand" } } }
  }
});

test("discovery exercises the bong variants and totals operations", async () => {
  const cases = await discoverVariables(
    catalogServer([
      {
        attributes: {
          ...catalogProduct("bong", "1-product").attributes,
          productOdId: 7
        }
      }
    ])
  );
  assert.deepEqual(cases.GET_BONG_BY_PRODUCT_OD_ID_QUERY, [
    { locale: "uk", productOdId: 7 },
    { locale: "ru", productOdId: 7 }
  ]);
  assert.deepEqual(
    cases.BONG_TOTALS_QUERY.map(({ locale }) => locale),
    ["uk", "ru"]
  );
  const [first] = cases.BONG_TOTALS_QUERY;
  assert.deepEqual(first.t0.category, { name: { eq: "bong" } });
});

test("price discovery covers separate regular and sale categories and a populated mixed query", async () => {
  const products = ["coal", "tobacco"].map((category, index) => ({
    attributes: {
      ...catalogProduct(category, String(index + 1)).attributes,
      price: 100,
      numberOf: 2,
      discount: index ? 10 : 0
    }
  }));
  const cases = await discoverVariables(catalogServer(products));
  const rows = products.map(({ attributes }) => ({
    ...attributes,
    category: attributes.category.data.attributes
  }));
  const first = cases.GET_CATEGORY_MIN_PRICE_QUERY;
  for (const category of ["coal", "tobacco"]) {
    assert.ok(
      first.some(
        ({ discountedFilters, undiscountedFilters }) =>
          discountedFilters.category?.name.eq === category &&
          undiscountedFilters.category?.name.eq === category
      )
    );
  }
  for (const name of [
    "GET_CATEGORY_MIN_PRICE_QUERY",
    "GET_CATEGORY_DISCOUNTED_PRICES_QUERY"
  ]) {
    const query = schema[name];
    assert.ok(
      cases[name].some(
        (variables) =>
          emptyRoots(query, priceQuery(rows, query, variables)).length === 0
      ),
      name
    );
  }
});
