import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const { buildListFilters, listKey, parseFilterParams } = createLoader({})(
  resolve(src, "utils/catalog/filters.ts")
);

test("dotted keys nest and comma separated values become typed lists", () => {
  assert.deepEqual(
    parseFilterParams([["currentProduct.tobacco.strength.in", "light,medium"]]),
    { currentProduct: { tobacco: { strength: { in: ["light", "medium"] } } } }
  );
  assert.deepEqual(
    parseFilterParams([
      ["price.between", "100,500"],
      ["isNew.eq", "true"],
      ["a", " x "]
    ]),
    { price: { between: [100, 500] }, isNew: { eq: [true] }, a: ["x"] }
  );
});

test("the last duplicate key wins and empty input gives no filters", () => {
  assert.deepEqual(
    parseFilterParams([
      ["a", "1"],
      ["a", "2"]
    ]),
    { a: [2] }
  );
  assert.deepEqual(parseFilterParams([]), {});
  assert.deepEqual(parseFilterParams(new URLSearchParams("b=false")), {
    b: [false]
  });
});

test("list filters put route filters first and URL filters last", () => {
  assert.deepEqual(
    buildListFilters({
      category: "tobacco",
      brandSlug: "molfar",
      urlFilters: { price: { between: [1, 2] } }
    }),
    {
      category: { name: { eq: "tobacco" } },
      type: { slugType: { eq: undefined } },
      brand: { slug: { eq: "molfar" } },
      price: { between: [1, 2] }
    }
  );
  assert.equal("brand" in buildListFilters({ category: "coal" }), false);
  assert.deepEqual(
    buildListFilters({
      defaultFilter: { numberOf: { gt: 0 }, discount: { gt: 0 } },
      urlFilters: { numberOf: { gt: [5] } }
    }),
    {
      category: { name: { eq: undefined } },
      type: { slugType: { eq: undefined } },
      numberOf: { gt: [5] },
      discount: { gt: 0 }
    }
  );
});

test("the list key ignores undefined leaves and separates locales and filters", () => {
  const withUndefined = buildListFilters({ category: "tobacco" });
  const without = {
    category: { name: { eq: "tobacco" } },
    type: { slugType: {} }
  };
  assert.equal(listKey("uk", withUndefined), listKey("uk", without));
  assert.notEqual(listKey("uk", withUndefined), listKey("ru", withUndefined));
  assert.notEqual(
    listKey("uk", withUndefined),
    listKey("uk", buildListFilters({ category: "coal" }))
  );
});
