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

test("catalogue tabs opened before pack weights can still paginate", () => {
  const { PRODUCT_ATTRIBUTES_FRAGMENT } = load(
    resolve(src, "query/fragments.ts")
  );
  const query =
    print(PRODUCT_ATTRIBUTES_FRAGMENT) +
    `
    query GetProductsQuery($locale: I18NLocaleCode!, $filters: ProductFiltersInput, $page: Int, $sort: [String] = ["numberOf:desc", "createdAt:desc"]) {
      products: products_connection(locale: $locale, filters: $filters, pagination: {pageSize: 24, page: $page}, sort: $sort) {
        data { ...ProductAttributes }
        meta { pagination { pageCount total page pageSize } }
      }
    }`;
  assert.equal(isAllowedGraphqlRequest(query, { locale: "uk", page: 2 }), true);
  assert.equal(
    isAllowedGraphqlRequest(query, { sort: ["unknown:asc"] }),
    false
  );
});

test("a tab opened before pack weights can still search from the header", () => {
  const { PRODUCT_ATTRIBUTES_FRAGMENT } = load(
    resolve(src, "query/fragments.ts")
  );
  const query =
    print(PRODUCT_ATTRIBUTES_FRAGMENT) +
    `
    query SearchProductsQuery($locale: I18NLocaleCode!, $name: String!, $limit: Int) {
      products: products_connection(locale: $locale, filters: { name: { containsi: $name } }, pagination: { limit: $limit }, sort: ["name:asc"]) {
        data { ...ProductAttributes }
      }
    }`;
  const variables = { locale: "uk", name: "Cola", limit: 10 };
  assert.equal(isAllowedGraphqlRequest(query, variables), true);
  assert.equal(
    isAllowedGraphqlRequest(query.replace("name:asc", "price:desc"), variables),
    false
  );
});

test("the proxy accepts the bong variants document and no edited copy of it", () => {
  const { GET_BONG_BY_PRODUCT_OD_ID_QUERY } = load(
    resolve(src, "query/bongProduct.ts")
  );
  const { GET_ACCESSORY_BY_PRODUCT_OD_ID_QUERY } = load(
    resolve(src, "query/accessory.ts")
  );
  const variables = { locale: "uk", productOdId: 1 };
  const query = print(GET_BONG_BY_PRODUCT_OD_ID_QUERY);
  assert.equal(
    query,
    print(GET_ACCESSORY_BY_PRODUCT_OD_ID_QUERY)
      .replace("GetAccessoryByProductOdId", "GetBongByProductOdId")
      .replace('eq: "accessory"', 'eq: "bong"')
  );
  assert.equal(isAllowedGraphqlRequest(query, variables), true);
  for (const [from, to] of [
    ['eq: "bong"', 'eq: "tobacco"'],
    ["compositeId\n", "compositeId\n price\n"]
  ]) {
    const edited = query.replace(from, to);
    assert.notEqual(edited, query);
    assert.equal(isAllowedGraphqlRequest(edited, variables), false, to);
  }
});
