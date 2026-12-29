import { print } from "graphql";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { load, src } from "./helpers/load-ts.mjs";
import {
  allowlistedDocumentsAt,
  hasGitRef
} from "./support/allowlisted-documents.mjs";

const previousDocuments = JSON.parse(
  readFileSync(resolve(src, "lib/previousGraphqlDocuments.json"), "utf8")
);
const { findAllowedGraphqlOperation, isAllowedGraphqlRequest } = load(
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
    assert.equal(
      isAllowedGraphqlRequest(query, {
        locale: "uk",
        name: "Cola",
        limit: 10,
        pageSize: 48
      }),
      true
    );
  }
});

test("the cart requests all 20 lines and the proxy still accepts the previous checkout document", () => {
  const current = print(schema.GET_PRODUCTS_BY_COMPOSITE_ID_QUERY);
  assert.match(current, /pagination: \{limit: 20\}/);
  const compositeIds = Array.from({ length: 20 }, (_, i) => `${i}-cup`);
  const variables = { locale: "uk", compositeIds };
  for (const query of [current, previousDocuments.GetProductsByCompositeId]) {
    const operation = findAllowedGraphqlOperation(query, variables);
    assert.equal(operation?.checkoutRead(variables), true);
    assert.equal(
      operation.checkoutRead({
        ...variables,
        compositeIds: [...compositeIds, "extra"]
      }),
      false
    );
  }
});

const LISTING_DOCUMENTS = [
  "GET_PRODUCTS_QUERY",
  "GET_TOP_PRODUCTS_QUERY",
  "GET_NEW_PRODUCTS_QUERY",
  "GET_DISCOUNT_PRODUCTS_QUERY"
];

test("listing documents take the page size as a variable, the search page keeps 24", () => {
  for (const name of LISTING_DOCUMENTS) {
    const query = print(schema[name]);
    assert.match(query, /\$pageSize: Int!/, name);
    assert.match(
      query,
      /pagination: \{pageSize: \$pageSize, page: \$page\}/,
      name
    );
  }
  assert.match(
    print(schema.GET_ALL_PRODUCTS_BY_NAME_QUERY),
    /pagination: \{pageSize: 24, page: \$page\}/
  );
});

test("the proxy accepts a listing page of 24 or 48 cards and no other size", () => {
  for (const name of LISTING_DOCUMENTS) {
    const query = print(schema[name]);
    const allowed = (pageSize) =>
      isAllowedGraphqlRequest(query, { locale: "uk", page: 2, pageSize });
    assert.equal(allowed(24), true, name);
    assert.equal(allowed(48), true, name);
    for (const pageSize of [
      0,
      1,
      23,
      25,
      47,
      49,
      96,
      250,
      48.5,
      "48",
      null,
      undefined
    ]) {
      assert.equal(allowed(pageSize), false, `${name} ${String(pageSize)}`);
    }
  }
});

test("the proxy accepts the page size of every listing", () => {
  const { listPageSize } = load(resolve(src, "utils/catalog/productPage.ts"));
  const { Category } = load(resolve(src, "utils/types/enum.ts"));
  const range = print(schema.GET_PRODUCTS_RANGE_QUERY);
  for (const category of [...Object.values(Category), null]) {
    const pageSize = listPageSize(category);
    for (const name of LISTING_DOCUMENTS) {
      assert.equal(
        isAllowedGraphqlRequest(print(schema[name]), {
          locale: "uk",
          page: 2,
          pageSize
        }),
        true,
        `${name} ${category}`
      );
    }
    assert.equal(
      isAllowedGraphqlRequest(range, {
        locale: "uk",
        start: pageSize,
        limit: pageSize
      }),
      true,
      `range ${category}`
    );
  }
});

test("a tobacco tab opened while the section showed 24 cards keeps working", () => {
  for (const name of LISTING_DOCUMENTS) {
    assert.equal(
      isAllowedGraphqlRequest(print(schema[name]), {
        locale: "uk",
        page: 3,
        pageSize: 24
      }),
      true,
      name
    );
  }
  assert.equal(
    isAllowedGraphqlRequest(print(schema.GET_PRODUCTS_RANGE_QUERY), {
      locale: "uk",
      start: 24,
      limit: 24
    }),
    true
  );
  assert.equal(
    isAllowedGraphqlRequest(print(GET_FILTER_QUERY), {
      locale: "uk",
      page: "/tobacco/*",
      brandFilters: { products: { category: { name: { eq: "tobacco" } } } }
    }),
    true
  );
});

// A previous document carries its page size in the text or, once regenerated, as a variable.
const sizeOf = (query) =>
  /\$pageSize: Int!/.test(query) ? { pageSize: 48 } : {};

test("a listing document of the previous deployment still paginates", () => {
  for (const name of [
    "GetProductsQuery",
    "GetTopProducts",
    "GetNewProducts",
    "GetDiscountProducts"
  ]) {
    const query = previousDocuments[name];
    assert.equal(
      isAllowedGraphqlRequest(query, {
        locale: "uk",
        page: 2,
        ...sizeOf(query)
      }),
      true,
      name
    );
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
  const query = previousDocuments.GetProductsQuery.replace(
    /\nfragment ProductCard[\s\S]*?\n}\n/,
    "\n"
  ).replace("...ProductCard", "...ProductAttributes");
  assert.doesNotMatch(query, /ProductCard/);
  assert.equal(
    isAllowedGraphqlRequest(query, { locale: "uk", page: 2, ...sizeOf(query) }),
    true
  );
  assert.equal(
    isAllowedGraphqlRequest(query, {
      sort: ["unknown:asc"],
      ...sizeOf(query)
    }),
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

test("the proxy accepts the pod variants document and no edited copy of it", () => {
  const { GET_POD_BY_PRODUCT_OD_ID_QUERY } = load(
    resolve(src, "query/podProduct.ts")
  );
  const { GET_ACCESSORY_BY_PRODUCT_OD_ID_QUERY } = load(
    resolve(src, "query/accessory.ts")
  );
  const variables = { locale: "uk", productOdId: 1 };
  const query = print(GET_POD_BY_PRODUCT_OD_ID_QUERY);
  assert.equal(
    query,
    print(GET_ACCESSORY_BY_PRODUCT_OD_ID_QUERY)
      .replace("GetAccessoryByProductOdId", "GetPodByProductOdId")
      .replace('eq: "accessory"', 'eq: "pod"')
  );
  assert.equal(isAllowedGraphqlRequest(query, variables), true);
  for (const [from, to] of [
    ['eq: "pod"', 'eq: "tobacco"'],
    ["compositeId\n", "compositeId\n price\n"]
  ]) {
    const edited = query.replace(from, to);
    assert.notEqual(edited, query);
    assert.equal(isAllowedGraphqlRequest(edited, variables), false, to);
  }
});

// City pages list whole sections now; this automation-only read had no browser caller.
const RETIRED = new Set(["GetLandingCandidates"]);

const { buildListFilters } = load(resolve(src, "utils/catalog/filters.ts"));
const { listSplit, splitFilters } = load(
  resolve(src, "utils/catalog/productPage.ts")
);
// The browser sends the filters as JSON.
const hookahOrder = JSON.parse(
  JSON.stringify(
    splitFilters(buildListFilters({ category: "hookah" }), listSplit("hookah"))
  )
);

const VARIABLES = {
  GetProductsOrder: {
    locale: "uk",
    filters: hookahOrder.head,
    countFilters: hookahOrder.tail,
    start: 0,
    limit: schema.PRODUCTS_ORDER_LIMIT
  },
  GetProductsByOdId: { locale: "uk", odIds: [1], limit: 1 },
  GetProductsRange: { locale: "uk", start: 0, limit: 48 },
  GetProductsQuery: { locale: "uk", page: 2, pageSize: 48 },
  GetTopProducts: { locale: "uk", page: 2, pageSize: 48 },
  GetNewProducts: { locale: "uk", page: 2, pageSize: 48 },
  GetDiscountProducts: { locale: "uk", page: 2, pageSize: 48 },
  ChangeProductLikes: { odId: 1, delta: 1 },
  CheckPromocode: { name: "WELCOME" },
  SearchProductsQuery: { locale: "uk", name: "Cola", limit: 10 },
  GetProductReviews: { odId: 1, start: 0, limit: 5 }
};
const rejectedOf = (documents) =>
  Object.entries(documents)
    .filter(
      ([name, query]) =>
        !isAllowedGraphqlRequest(query, VARIABLES[name] ?? { locale: "uk" })
    )
    .map(([name]) => name);

test("a tab left open from the previous deployment keeps every request working", () => {
  assert.ok(Object.keys(previousDocuments).length >= 10);
  assert.deepEqual(rejectedOf(previousDocuments), []);
});

test(
  "every document the browser code on origin/main sends is accepted",
  {
    skip:
      !process.env.CI &&
      !hasGitRef("origin/main") &&
      "origin/main is not fetched"
  },
  () => {
    assert.ok(
      hasGitRef("origin/main"),
      "CI must fetch origin/main: this test is what catches a stale previousGraphqlDocuments.json"
    );
    const documents = Object.fromEntries(
      Object.entries(allowlistedDocumentsAt("origin/main")).filter(
        ([name]) => !RETIRED.has(name)
      )
    );
    assert.ok(documents.SearchProductsQuery);
    assert.ok(documents.GetProductsByCompositeId);
    assert.ok(documents.GetProductsRange);
    assert.deepEqual(rejectedOf(documents), []);
  }
);

test("a previous document keeps its variable checks and nothing else is let in", () => {
  const range = previousDocuments.GetProductsRange;
  assert.equal(
    isAllowedGraphqlRequest(range, { locale: "uk", start: 0, limit: 1000 }),
    false
  );
  assert.equal(
    isAllowedGraphqlRequest(
      previousDocuments.SearchProductsQuery.replace(
        "alternativeText",
        "alternativeText\n caption"
      ),
      { locale: "uk" }
    ),
    false
  );
});

test("a tab from the deployment before pack weights still sends the image fields it knew", () => {
  const range = previousDocuments.GetProductsRange.replace(
    /\nfragment ProductCard[\s\S]*?\n}\n/,
    "\n"
  ).replace("...ProductCard", "...ProductAttributes");
  assert.doesNotMatch(range, /ProductCard/);
  assert.equal(
    isAllowedGraphqlRequest(range, { locale: "uk", start: 0, limit: 24 }),
    true
  );
});

test("header search may ask for at most 24 products", () => {
  for (const query of [
    print(schema.SEARCH_PRODUCTS_QUERY),
    previousDocuments.SearchProductsQuery
  ]) {
    const allowed = (limit) =>
      isAllowedGraphqlRequest(query, { locale: "uk", name: "Cola", limit });
    assert.equal(allowed(10), true);
    assert.equal(allowed(1), true);
    assert.equal(allowed(24), true);
    for (const limit of [0, -1, 25, 500, 10.5, "10", null, undefined]) {
      assert.equal(allowed(limit), false, String(limit));
    }
  }
});

test("the reviews query takes only a product number and a page", () => {
  const { GET_PRODUCT_REVIEWS_QUERY } = load(resolve(src, "query/reviews.ts"));
  const query = print(GET_PRODUCT_REVIEWS_QUERY);
  assert.doesNotMatch(query, /phone/i);
  const allowed = (variables) => isAllowedGraphqlRequest(query, variables);
  for (const variables of [
    { odId: 101, start: 0, limit: 5 },
    { odId: 0, start: 10000, limit: 1 },
    { odId: 7, start: 5, limit: 20 },
    { odId: 2147483647, start: 0, limit: 5 }
  ]) {
    assert.equal(allowed(variables), true, JSON.stringify(variables));
  }
  for (const variables of [
    { odId: 101, start: 0, limit: 5, locale: "uk" },
    { odId: 101, start: 0, limit: 21 },
    { odId: 101, start: 0, limit: 0 },
    { odId: 101, start: -1, limit: 5 },
    { odId: 101, start: 10001, limit: 5 },
    { odId: "1", start: 0, limit: 5 },
    { odId: -1, start: 0, limit: 5 },
    { odId: 1.5, start: 0, limit: 5 },
    { odId: 2147483648, start: 0, limit: 5 },
    { start: 0, limit: 5 },
    { odId: 101, limit: 5 },
    { odId: 101, start: 0 },
    {}
  ]) {
    assert.equal(allowed(variables), false, JSON.stringify(variables));
  }
  assert.equal(
    isAllowedGraphqlRequest(query.replace("lastName", "lastName\n phone"), {
      odId: 101,
      start: 0,
      limit: 5
    }),
    false
  );
});
