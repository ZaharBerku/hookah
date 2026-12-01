import { parse, print } from "graphql";
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  compareShapes,
  compareValues,
  describe,
  emptyRoots,
  toV4
} from "./strapi-contract/contract.mjs";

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
