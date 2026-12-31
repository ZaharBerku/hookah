import { print } from "graphql";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { load, src } from "./helpers/load-ts.mjs";

const { isAllowedGraphqlRequest } = load(
  resolve(src, "lib/graphqlAllowlist.ts")
);
const {
  CREATE_ORDER_MUTATION,
  GET_ORDER_BY_DOCUMENT_ID_QUERY,
  GET_ORDER_BY_KEY_QUERY,
  GET_UNNOTIFIED_ORDERS_QUERY
} = load(resolve(src, "query/order.ts"));
const query = print(CREATE_ORDER_MUTATION);

test("the public proxy does not expose order creation", () => {
  const variables = { data: { order: [{ odId: 169, quantity: 1 }] } };
  assert.equal(isAllowedGraphqlRequest(query, variables), false);
  assert.equal(
    isAllowedGraphqlRequest(
      "mutation { createOrder(data: { order: [] }) { data { id } } }"
    ),
    false
  );
});

test("every order selection that feeds a post asks for the document id", () => {
  for (const document of [
    CREATE_ORDER_MUTATION,
    GET_ORDER_BY_KEY_QUERY,
    GET_UNNOTIFIED_ORDERS_QUERY,
    GET_ORDER_BY_DOCUMENT_ID_QUERY
  ]) {
    assert.match(print(document), /attributes\s*\{\s*documentId\b/);
  }
});

test("staff recovery requests the original checkout lines without exposing financial terms", () => {
  for (const query of [
    GET_ORDER_BY_KEY_QUERY,
    GET_UNNOTIFIED_ORDERS_QUERY,
    GET_ORDER_BY_DOCUMENT_ID_QUERY
  ]) {
    const text = print(query);
    assert.equal(
      text.match(/\boriginalItems\b/g)?.length,
      text.match(/\borders_connection\b/g).length
    );
    assert.doesNotMatch(text, /privateTerms|purchaseKop|orderPaymentEntries/);
    assert.equal(isAllowedGraphqlRequest(text, {}), false);
  }
});
