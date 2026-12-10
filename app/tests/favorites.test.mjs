import { print } from "graphql";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { describe, test } from "node:test";

import { load, src } from "./helpers/load-ts.mjs";

const { MAX_FAVORITES, forgetLikes, latestFavorites, readLikedOdIds } = load(
  resolve(src, "lib/likes.ts")
);
const { isAllowedGraphqlRequest } = load(
  resolve(src, "lib/graphqlAllowlist.ts")
);
const { GET_PRODUCTS_BY_OD_ID_QUERY } = load(resolve(src, "query/schema.ts"));

const KEY = "likes";
const query = print(GET_PRODUCTS_BY_OD_ID_QUERY);

const createStorage = (raw) => {
  const values = new Map(raw === undefined ? [] : [[KEY, raw]]);
  return {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, value),
    stored: () => JSON.parse(values.get(KEY) ?? "null")
  };
};

describe("favorites list", () => {
  test("reads liked products as unique whole ids in the order they were liked", () => {
    const storage = createStorage(
      JSON.stringify([7, "42", 7, "x", -1, 1.5, null, "", 3])
    );
    assert.deepEqual(readLikedOdIds(storage, KEY), [7, 42, 3]);
  });

  test("a broken or missing list reads as empty", () => {
    assert.deepEqual(readLikedOdIds(createStorage("{oops"), KEY), []);
    assert.deepEqual(readLikedOdIds(createStorage('{"a":1}'), KEY), []);
    assert.deepEqual(readLikedOdIds(createStorage(), KEY), []);
    assert.deepEqual(readLikedOdIds(null, KEY), []);
  });

  test("shows the latest likes first and no more than the limit", () => {
    assert.deepEqual(latestFavorites([1, 2, 3]), [3, 2, 1]);
    const many = Array.from({ length: MAX_FAVORITES + 5 }, (_, index) => index);
    const shown = latestFavorites(many);
    assert.equal(shown.length, MAX_FAVORITES);
    assert.equal(shown[0], MAX_FAVORITES + 4);
    assert.equal(shown.at(-1), 5);
  });

  test("forgets products that left the catalog and keeps the rest", () => {
    const storage = createStorage(JSON.stringify([7, "42", 3]));
    assert.equal(forgetLikes(storage, KEY, [42, 99]), true);
    assert.deepEqual(storage.stored(), [7, 3]);
  });

  test("forgetting nothing does not write", () => {
    const storage = createStorage(JSON.stringify([7]));
    storage.setItem = () => assert.fail("unexpected write");
    assert.equal(forgetLikes(storage, KEY, []), true);
  });
});

describe("GraphQL allowlist for favorites", () => {
  const allowed = (variables) => isAllowedGraphqlRequest(query, variables);

  test("accepts a list of liked product ids in a storefront locale", () => {
    assert.equal(allowed({ locale: "uk", odIds: [1, 2], limit: 2 }), true);
    assert.equal(allowed({ locale: "ru", odIds: [5], limit: 1 }), true);
    const full = Array.from({ length: MAX_FAVORITES }, (_, index) => index);
    assert.equal(
      allowed({ locale: "uk", odIds: full, limit: MAX_FAVORITES }),
      true
    );
  });

  test("rejects lists that are empty, too long or not ids", () => {
    const long = Array.from({ length: MAX_FAVORITES + 1 }, (_, index) => index);
    for (const variables of [
      { locale: "uk", odIds: [], limit: 0 },
      { locale: "uk", odIds: long, limit: long.length },
      { locale: "uk", odIds: ["1"], limit: 1 },
      { locale: "uk", odIds: [-1], limit: 1 },
      { locale: "uk", odIds: [1.5], limit: 1 },
      { locale: "uk", odIds: 1, limit: 1 }
    ]) {
      assert.equal(allowed(variables), false, JSON.stringify(variables));
    }
  });

  test("rejects a limit that differs from the list, other locales and extra variables", () => {
    assert.equal(allowed({ locale: "uk", odIds: [1], limit: 250 }), false);
    assert.equal(allowed({ locale: "uk", odIds: [1] }), false);
    assert.equal(allowed({ locale: "en", odIds: [1], limit: 1 }), false);
    assert.equal(
      allowed({ locale: "uk", odIds: [1], limit: 1, filters: {} }),
      false
    );
  });
});
