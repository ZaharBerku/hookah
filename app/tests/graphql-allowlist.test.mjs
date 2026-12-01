import { print } from "graphql";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { load, src } from "./helpers/load-ts.mjs";

const { isAllowedGraphqlRequest } = load(
  resolve(src, "lib/graphqlAllowlist.ts")
);
const schema = load(resolve(src, "query/schema.ts"));
const { GET_FILTER_QUERY } = load(resolve(src, "query/filter.ts"));
const { CHECK_PROMOCODE } = load(resolve(src, "query/promocode.ts"));

test("the proxy accepts the Strapi 5 documents the browser sends", () => {
  for (const document of [
    schema.GET_PRODUCTS_QUERY,
    schema.GET_TOP_PRODUCTS_QUERY,
    schema.SEARCH_PRODUCTS_QUERY,
    schema.GET_PRODUCTS_BY_COMPOSITE_ID_QUERY,
    GET_FILTER_QUERY,
    CHECK_PROMOCODE
  ]) {
    const query = print(document);
    assert.match(query, /_connection\(/);
    assert.equal(isAllowedGraphqlRequest(query, { locale: "uk" }), true);
  }
});

test("the proxy rejects the Strapi 4 spelling of an allowed document", () => {
  const query = print(schema.GET_PRODUCTS_QUERY).replace(
    "products: products_connection(",
    "products("
  );
  assert.equal(isAllowedGraphqlRequest(query, { locale: "uk" }), false);
});

test("the likes mutation keeps its variable check", () => {
  const query = print(schema.UPDATE_LIKES_MUTATION);
  assert.equal(
    isAllowedGraphqlRequest(query, { odId: 7, data: { likes: 3 } }),
    true
  );
  for (const variables of [
    { odId: 7, data: { likes: 3, price: 1 } },
    { odId: "x", data: { likes: 3 } },
    { odId: 7, data: { likes: 1.5 } }
  ]) {
    assert.equal(isAllowedGraphqlRequest(query, variables), false);
  }
});
