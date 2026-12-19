import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { createLoader, src } from "./support/load-tsx.mjs";

const {
  FILTER_FIELDS,
  appliedFilterCount,
  buildListFilters,
  dropRenamedParams,
  isListField,
  isOptionChecked,
  toggleOption,
  listKey,
  parseFilterParams,
  priceRangeFilter,
  priceRangeValue,
  sameFilters,
  withFilterParams
} = createLoader({})(resolve(src, "utils/catalog/filters.ts"));
const productSchema = fileURLToPath(
  new URL(
    "../../admin/src/api/product/content-types/product/schema.json",
    import.meta.url
  )
);

test("dotted keys nest and comma separated values become typed lists", () => {
  assert.deepEqual(
    parseFilterParams([["currentProduct.tobacco.strength.in", "light,medium"]]),
    { currentProduct: { tobacco: { strength: { in: ["light", "medium"] } } } }
  );
  assert.deepEqual(
    parseFilterParams([
      ["price.between", "100,500"],
      ["numberOf.gt", "true"],
      ["name", " x "]
    ]),
    { price: { between: [100, 500] }, numberOf: { gt: true }, name: "x" }
  );
});

test("the applied filter count counts each picked option once and ignores other params", () => {
  assert.equal(
    appliedFilterCount(
      new URLSearchParams(
        "currentProduct.tobacco.weight.in=100,250&price.between=100,500&numberOf.gt=0&sort=cheap&page=2&utm_source=x"
      )
    ),
    4
  );
  assert.equal(appliedFilterCount(new URLSearchParams("sort=cheap")), 0);
  assert.equal(appliedFilterCount(new URLSearchParams("brand.slug.in=")), 0);
});

test("the last duplicate key wins and empty input gives no filters", () => {
  assert.deepEqual(
    parseFilterParams([
      ["likes", "1"],
      ["likes", "2"]
    ]),
    { likes: 2 }
  );
  assert.deepEqual(parseFilterParams([]), {});
  assert.deepEqual(parseFilterParams(new URLSearchParams("slug=false")), {
    slug: false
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

test("keys that reach into object internals are ignored and pollute nothing", () => {
  for (const key of [
    "__proto__.polluted",
    "__proto__.toString",
    "constructor.prototype.polluted",
    "__proto__.__proto__.polluted",
    "price.__proto__.polluted",
    "price.constructor.prototype.polluted",
    "toString.polluted",
    "__proto__"
  ]) {
    assert.deepEqual(parseFilterParams([[key, "1"]]), {}, key);
  }
  assert.equal({}.polluted, undefined);
  assert.equal(typeof {}.toString, "function");
  assert.equal(
    Object.getPrototypeOf(parseFilterParams([["__proto__", "1"]])),
    Object.prototype
  );
});

test("params that are not product filters are ignored", () => {
  assert.deepEqual(
    parseFilterParams([
      ["utm_source", "google"],
      ["gclid", "abc"],
      ["fbclid", "x.y"],
      ["price.between", "1,2"]
    ]),
    { price: { between: [1, 2] } }
  );
});

test("a key nested under an existing value replaces it instead of failing", () => {
  assert.deepEqual(
    parseFilterParams([
      ["price", "1"],
      ["price.between", "1,2"]
    ]),
    { price: { between: [1, 2] } }
  );
});

// Stock bookkeeping the CMS keeps on the product but never lists by.
const INTERNAL_FIELDS = new Set(["stockBase", "restockHeldUntil"]);

test("catalog filters accept public product fields and exclude editorial fields", (t) => {
  if (!existsSync(productSchema)) {
    t.skip("the admin schema is not part of this checkout");
    return;
  }
  const { attributes } = JSON.parse(readFileSync(productSchema, "utf8"));
  for (const [field, attribute] of Object.entries(attributes)) {
    const isPublicFilter = !attribute.private && !INTERNAL_FIELDS.has(field);
    assert.equal(FILTER_FIELDS.has(field), isPublicFilter, field);
    if (!isPublicFilter) {
      assert.deepEqual(parseFilterParams([[field, "1"]]), {}, field);
    }
  }
  for (const field of ["documentId", "and", "or", "not"]) {
    assert.ok(FILTER_FIELDS.has(field), field);
  }
});

test("only numeric fields turn URL values into numbers", () => {
  assert.deepEqual(
    parseFilterParams([
      ["brand.slug.in", "gipsy,2x2-hookah,420"],
      ["packWeight.in", "50,100"],
      ["price.between", "100,1e3"]
    ]),
    {
      brand: { slug: { in: ["gipsy", "2x2-hookah", "420"] } },
      packWeight: { in: [50, 100] },
      price: { between: [100, "1e3"] }
    }
  );
});

test("the old tobacco weight param filters by the pack weight", () => {
  assert.deepEqual(
    parseFilterParams([["currentProduct.tobacco.weights.size.in", "50,250"]]),
    { packWeight: { in: [50, 250] } }
  );
  assert.deepEqual(
    parseFilterParams([
      ["currentProduct.tobacco.weights.size.in", "50"],
      ["packWeight.in", "100"]
    ]),
    { packWeight: { in: [100] } }
  );
  assert.equal(
    withFilterParams(
      "currentProduct.tobacco.weights.size.in=50",
      parseFilterParams([["currentProduct.tobacco.weights.size.in", "50"]])
    ).toString(),
    "packWeight.in=50"
  );
});

test("changing the pack weight drops the old weight param", () => {
  const params = new URLSearchParams(
    "currentProduct.tobacco.weights.size.in=50&brand.slug.in=swipe"
  );
  dropRenamedParams(params, "brand.slug.in");
  assert.equal(params.has("currentProduct.tobacco.weights.size.in"), true);
  dropRenamedParams(params, "packWeight.in");
  assert.equal(params.toString(), "brand.slug.in=swipe");
});

test("applying filters rewrites only the filter params of the URL", () => {
  const params = withFilterParams(
    "?sort=cheap&page=3&brand.slug.in=karma&utm_source=x",
    {
      brand: { slug: { in: ["gipsy", "2x2-hookah"] } },
      price: { between: [100, 500] },
      type: { slugType: { in: [] } }
    }
  );
  assert.deepEqual(Object.fromEntries(params), {
    sort: "cheap",
    utm_source: "x",
    "brand.slug.in": "gipsy,2x2-hookah",
    "price.between": "100,500"
  });
  assert.deepEqual(
    Object.fromEntries(withFilterParams("?sort=new&price.between=1,2", {})),
    { sort: "new" }
  );
});

test("filters compare equal regardless of key order", () => {
  assert.equal(
    sameFilters(
      { price: { between: [1, 2] }, brand: { slug: { in: ["a"] } } },
      { brand: { slug: { in: ["a"] } }, price: { between: [1, 2] } }
    ),
    true
  );
  assert.equal(
    sameFilters(
      { brand: { slug: { in: ["a"] } } },
      { brand: { slug: { in: ["b"] } } }
    ),
    false
  );
  assert.equal(sameFilters({}, {}), true);
});

test("comparison operators take one value and list operators keep lists", () => {
  assert.deepEqual(
    parseFilterParams([
      ["numberOf.gt", "0"],
      ["discount.gt", "0"],
      ["brand.slug.in", "a"],
      ["price.between", "1,2"]
    ]),
    {
      numberOf: { gt: 0 },
      discount: { gt: 0 },
      brand: { slug: { in: ["a"] } },
      price: { between: [1, 2] }
    }
  );
  assert.deepEqual(
    parseFilterParams([
      ["brand.slug.notIn", "a"],
      ["numberOf.gte", "1,5"]
    ]),
    { brand: { slug: { notIn: ["a"] } }, numberOf: { gte: 5 } }
  );
});

test("toggles round-trip through the URL", () => {
  const toggles = { numberOf: { gt: 0 }, discount: { gt: 0 } };
  const params = withFilterParams("?page=2", toggles);
  assert.deepEqual(Object.fromEntries(params), {
    "numberOf.gt": "0",
    "discount.gt": "0"
  });
  assert.deepEqual(parseFilterParams(params), toggles);
  const { canonicalListPage } = createLoader({
    "@/lib/server": { cachedQuery: async () => ({ data: {} }) }
  })(resolve(src, "lib/productList.ts"));
  assert.equal(
    canonicalListPage({ page: "2", "numberOf.gt": "0", "discount.gt": "0" }),
    1
  );
});

test("a checkbox on a non-list operator keeps one choice", () => {
  const name = "currentProduct.hookah.material.containsi";
  assert.equal(isListField(name), false);
  let value = toggleOption(name, undefined, "steel");
  assert.equal(value, "steel");
  value = toggleOption(name, value, "wood");
  assert.equal(value, "wood");
  assert.equal(isOptionChecked(name, value, "wood"), true);
  assert.equal(isOptionChecked(name, value, "steel"), false);
  assert.equal(isOptionChecked(name, "wood", "w"), false);
  assert.equal(toggleOption(name, value, "wood"), undefined);

  const params = withFilterParams("", {
    currentProduct: { hookah: { material: { containsi: value } } }
  });
  assert.deepEqual(Object.fromEntries(params), { [name]: "wood" });
  const parsed = parseFilterParams(params);
  assert.equal(parsed.currentProduct.hookah.material.containsi, "wood");
  assert.equal(
    isOptionChecked(
      name,
      parsed.currentProduct.hookah.material.containsi,
      "wood"
    ),
    true
  );
  assert.equal(toggleOption(name, ["steel", "wood"], "steel"), "steel");
  assert.equal(isOptionChecked(name, ["steel", "wood"], "wood"), true);
});

test("a checkbox on a list operator stays multi-select", () => {
  const name = "brand.slug.in";
  assert.equal(isListField(name), true);
  let value = toggleOption(name, undefined, "a");
  assert.deepEqual(value, ["a"]);
  value = toggleOption(name, value, "b");
  assert.deepEqual(value, ["a", "b"]);
  assert.equal(isOptionChecked(name, value, "a"), true);
  assert.deepEqual(toggleOption(name, value, "a"), ["b"]);
  assert.equal(toggleOption(name, ["b"], "b"), undefined);
  assert.deepEqual(toggleOption(name, "a", "b"), ["a", "b"]);
  assert.equal(isOptionChecked(name, "ab", "a"), false);
  assert.deepEqual(
    toggleOption("currentProduct.coal.size.in", [25], "25"),
    undefined
  );
  assert.deepEqual(
    Object.fromEntries(
      withFilterParams("", { brand: { slug: { in: value } } })
    ),
    { "brand.slug.in": "a,b" }
  );
});

test("buildListFilters adds the subtype after the type", () => {
  const filters = buildListFilters({
    category: "accessory",
    type: "chasha",
    subtype: "hlyniani",
    brandSlug: "gorilla"
  });
  assert.deepEqual(Object.keys(filters), [
    "category",
    "type",
    "subtype",
    "brand"
  ]);
  assert.deepEqual(filters.subtype, { slug: { eq: "hlyniani" } });
  const input = {
    category: "accessory",
    type: "chasha",
    brandSlug: "gorilla",
    urlFilters: { price: { between: [1, 2] } }
  };
  assert.deepEqual(buildListFilters({ ...input, subtype: null }), {
    category: { name: { eq: "accessory" } },
    type: { slugType: { eq: "chasha" } },
    brand: { slug: { eq: "gorilla" } },
    price: { between: [1, 2] }
  });
  assert.equal("subtype" in buildListFilters(input), false);
  assert.deepEqual(parseFilterParams([["subtype.slug.eq", "hlyniani"]]), {
    subtype: { slug: { eq: "hlyniani" } }
  });
});

test("the page sub-category wins over a URL sub-category", () => {
  const route = {
    category: "accessory",
    type: "chasha",
    subtype: "hlyniani",
    brandSlug: "gorilla"
  };
  const filters = buildListFilters({
    ...route,
    defaultFilter: { subtype: { slug: { eq: "sylikonovi" } } },
    urlFilters: {
      subtype: { slug: { eq: "elektronni" } },
      price: { between: [1, 2] }
    }
  });
  assert.deepEqual(filters.subtype, { slug: { eq: "hlyniani" } });
  assert.deepEqual(Object.keys(filters), [
    "category",
    "type",
    "subtype",
    "brand",
    "price"
  ]);
  const plain = buildListFilters({
    ...route,
    urlFilters: { price: { between: [1, 2] } }
  });
  assert.equal(
    JSON.stringify(plain),
    JSON.stringify({
      category: { name: { eq: "accessory" } },
      type: { slugType: { eq: "chasha" } },
      subtype: { slug: { eq: "hlyniani" } },
      brand: { slug: { eq: "gorilla" } },
      price: { between: [1, 2] }
    })
  );
  assert.deepEqual(
    buildListFilters({
      category: "accessory",
      type: "chasha",
      urlFilters: { subtype: { slug: { eq: "elektronni" } } }
    }).subtype,
    { slug: { eq: "elektronni" } }
  );
});

test("a sub-category URL filter parses as a multi-select string filter", () => {
  const SUBTYPE_FILTER = "subtype.slug.in";
  assert.equal(isListField(SUBTYPE_FILTER), true);
  const filters = parseFilterParams([[SUBTYPE_FILTER, "hlyniani,sylikonovi"]]);
  assert.deepEqual(filters, {
    subtype: { slug: { in: ["hlyniani", "sylikonovi"] } }
  });
  assert.deepEqual(Object.fromEntries(withFilterParams("", filters)), {
    [SUBTYPE_FILTER]: "hlyniani,sylikonovi"
  });
  assert.deepEqual(
    buildListFilters({
      category: "accessory",
      type: "chasha",
      brandSlug: "gorilla",
      urlFilters: filters
    }).subtype,
    { slug: { in: ["hlyniani", "sylikonovi"] } }
  );
  assert.deepEqual(
    buildListFilters({
      category: "accessory",
      type: "chasha",
      subtype: "elektronni",
      urlFilters: filters
    }).subtype,
    { slug: { eq: "elektronni" } }
  );
});

test("price slider top end leaves the price open above", () => {
  assert.deepEqual(priceRangeFilter([500, 10000], 0, 10000), {
    between: undefined,
    gte: 500
  });
  assert.deepEqual(priceRangeFilter([0, 10000], 0, 10000), {
    between: undefined,
    gte: undefined
  });
  assert.deepEqual(priceRangeFilter([500, 4000], 0, 10000), {
    between: [500, 4000],
    gte: undefined
  });
});

test("price slider shows an open range at its top end", () => {
  assert.deepEqual(priceRangeValue({ between: [100, 400] }, 1000), [100, 400]);
  assert.deepEqual(priceRangeValue({ gte: 300 }, 1000), [300, 1000]);
  assert.equal(priceRangeValue({}, 1000), undefined);
  assert.equal(priceRangeValue(undefined, 1000), undefined);
});

test("an open price range survives the URL round trip", () => {
  const filters = parseFilterParams(
    withFilterParams("", { price: { gte: 500 } }).entries()
  );
  assert.deepEqual(filters, { price: { gte: 500 } });
});

test("a price slider moved back to its full range applies no filter", () => {
  const applied = parseFilterParams(
    withFilterParams("", { price: { between: undefined, gte: undefined } })
  );
  assert.deepEqual(applied, {});
});
