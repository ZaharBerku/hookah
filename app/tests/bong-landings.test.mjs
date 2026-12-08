import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { ApolloError } = appRequire("@apollo/client/errors");

const loadSource = (path, stubs = {}) =>
  createLoader(stubs)(resolve(src, path));

const GLASS = {
  field: "currentProduct.bong.material",
  operator: "eq",
  value: "glass"
};
const ACRYLIC_URL = {
  currentProduct: { bong: { material: { in: ["acrylic"] } } }
};

const graphqlRejection = (code = "BAD_USER_INPUT") =>
  new ApolloError({
    graphQLErrors: [
      { message: 'Field "bong" is not defined', extensions: { code } }
    ]
  });

const networkRejection = (statusCode, code) =>
  new ApolloError({
    networkError: Object.assign(new Error("Response not successful"), {
      statusCode,
      result: { errors: code ? [{ extensions: { code } }] : [] }
    })
  });

test("the landing registry lists the bong and pipe landings in group order", () => {
  const { BONG_TYPES, LANDING_GROUPS, LANDINGS } = loadSource(
    "utils/catalog/bong.ts"
  );
  assert.deepEqual(
    [...BONG_TYPES],
    [
      "bonhy",
      "hryndery",
      "trubky",
      "shlify",
      "sitky",
      "papir-ta-konusy",
      "vaporaizery"
    ]
  );
  assert.deepEqual([...LANDING_GROUPS], ["material", "height", "percolator"]);
  assert.deepEqual(
    LANDINGS.map(({ type, slug, group, filter }) => [
      `${type}/${slug}`,
      group,
      filter.field,
      filter.operator,
      filter.value
    ]),
    [
      [
        "bonhy/sklyani",
        "material",
        "currentProduct.bong.material",
        "eq",
        "glass"
      ],
      [
        "bonhy/akrylovi",
        "material",
        "currentProduct.bong.material",
        "eq",
        "acrylic"
      ],
      [
        "bonhy/sylikonovi",
        "material",
        "currentProduct.bong.material",
        "eq",
        "silicone"
      ],
      [
        "bonhy/keramichni",
        "material",
        "currentProduct.bong.material",
        "eq",
        "ceramics"
      ],
      ["bonhy/do-20-sm", "height", "currentProduct.bong.height", "eq", "to20"],
      [
        "bonhy/21-35-sm",
        "height",
        "currentProduct.bong.height",
        "eq",
        "from21to35"
      ],
      [
        "bonhy/vid-36-sm",
        "height",
        "currentProduct.bong.height",
        "eq",
        "from36"
      ],
      [
        "bonhy/z-perkolyatorom",
        "percolator",
        "currentProduct.bong.percolator",
        "eq",
        true
      ],
      [
        "trubky/sklyani",
        "material",
        "currentProduct.bong.material",
        "eq",
        "glass"
      ],
      [
        "trubky/derevyani",
        "material",
        "currentProduct.bong.material",
        "eq",
        "wood"
      ]
    ]
  );
  const { landingKey } = loadSource("utils/catalog/bong.ts");
  assert.equal(new Set(LANDINGS.map(landingKey)).size, 10);
});

test("landings are found only under their own type", () => {
  const { landingOf, landingsOf, LANDINGS } = loadSource(
    "utils/catalog/bong.ts"
  );
  assert.deepEqual(landingOf("bonhy", "sklyani").filter, GLASS);
  assert.equal(landingOf("hryndery", "sklyani"), undefined);
  assert.deepEqual(landingOf("trubky", "sklyani").filter, GLASS);
  assert.equal(landingOf("trubky", "derevyani").filter.value, "wood");
  assert.equal(landingOf("bonhy", "derevyani"), undefined);
  assert.equal(landingOf("bonhy", "toString"), undefined);
  assert.equal(landingOf("bonhy", "unknown"), undefined);
  assert.deepEqual(
    landingsOf("bonhy"),
    LANDINGS.filter(({ type }) => type === "bonhy")
  );
  assert.deepEqual(
    landingsOf("trubky").map(({ slug }) => slug),
    ["sklyani", "derevyani"]
  );
  assert.deepEqual(landingsOf("hryndery"), []);
});

test("URL filters cannot override the landing filter", () => {
  const { buildListFilters } = loadSource("utils/catalog/filters.ts");
  for (const urlFilters of [
    ACRYLIC_URL,
    { currentProduct: { bong: "x" } },
    { currentProduct: "x" },
    { currentProduct: { bong: { material: "acrylic" } } }
  ]) {
    const before = structuredClone(urlFilters);
    const filters = buildListFilters({
      category: "bong",
      type: "bonhy",
      landing: GLASS,
      urlFilters
    });
    assert.deepEqual(filters.currentProduct.bong.material, { eq: "glass" });
    assert.deepEqual(urlFilters, before);
  }
});

test("the landing filter keeps the other bong filters beside it", () => {
  const { buildListFilters } = loadSource("utils/catalog/filters.ts");
  const urlFilters = {
    currentProduct: {
      bong: { height: { in: ["to20"] } },
      hookah: { material: { eq: "steel" } }
    },
    price: { between: [1, 2] }
  };
  const before = structuredClone(urlFilters);
  const filters = buildListFilters({
    category: "bong",
    type: "bonhy",
    landing: GLASS,
    urlFilters
  });
  assert.deepEqual(filters.currentProduct, {
    bong: { height: { in: ["to20"] }, material: { eq: "glass" } },
    hookah: { material: { eq: "steel" } }
  });
  assert.deepEqual(filters.price, { between: [1, 2] });
  assert.deepEqual(urlFilters, before);
});

test("a preset filter object is not mutated by the landing", () => {
  const { applyLandingFilter } = loadSource("utils/catalog/filters.ts");
  const filters = { currentProduct: { bong: { height: { eq: "to20" } } } };
  const before = structuredClone(filters);
  const scoped = applyLandingFilter(filters, {
    field: "currentProduct.bong.percolator",
    operator: "eq",
    value: true
  });
  assert.notEqual(scoped, filters);
  assert.deepEqual(scoped.currentProduct.bong, {
    height: { eq: "to20" },
    percolator: { eq: true }
  });
  assert.deepEqual(filters, before);
  assert.equal(applyLandingFilter(filters), filters);
  assert.equal(applyLandingFilter(filters, null), filters);
});

test("lists without a landing keep their filters and key order", () => {
  const { buildListFilters } = loadSource("utils/catalog/filters.ts");
  const input = {
    category: "bong",
    type: "bonhy",
    urlFilters: ACRYLIC_URL
  };
  const expected = {
    category: { name: { eq: "bong" } },
    type: { slugType: { eq: "bonhy" } },
    currentProduct: { bong: { material: { in: ["acrylic"] } } }
  };
  for (const filters of [
    buildListFilters(input),
    buildListFilters({ ...input, landing: null })
  ]) {
    assert.equal(JSON.stringify(filters), JSON.stringify(expected));
  }
});

test("a landing filter typed into the URL does not replace the page one", () => {
  const { buildListFilters, parseFilterParams } = loadSource(
    "utils/catalog/filters.ts"
  );
  const filters = buildListFilters({
    category: "bong",
    type: "bonhy",
    landing: GLASS,
    urlFilters: parseFilterParams([
      ["currentProduct.bong.material.in", "acrylic"]
    ])
  });
  assert.deepEqual(filters.currentProduct.bong.material, { eq: "glass" });
});

test("only a query Strapi refuses to run counts as rejected", () => {
  const { isRejectedQuery } = loadSource("lib/rejectedQuery.ts");
  assert.equal(isRejectedQuery(graphqlRejection("BAD_USER_INPUT")), true);
  assert.equal(
    isRejectedQuery(graphqlRejection("GRAPHQL_VALIDATION_FAILED")),
    true
  );
  assert.equal(
    isRejectedQuery(networkRejection(400, "GRAPHQL_VALIDATION_FAILED")),
    true
  );
  assert.equal(isRejectedQuery(networkRejection(400)), true);
  // The shape a Strapi without the bong fields answers with.
  assert.equal(isRejectedQuery(networkRejection(400, "BAD_USER_INPUT")), true);
  assert.equal(isRejectedQuery(networkRejection(200, "BAD_USER_INPUT")), true);
  for (const error of [
    networkRejection(500),
    networkRejection(500, "INTERNAL_SERVER_ERROR"),
    graphqlRejection("INTERNAL_SERVER_ERROR"),
    graphqlRejection("FORBIDDEN"),
    new ApolloError({ networkError: new TypeError("fetch failed") }),
    new Error("Strapi product listing timed out"),
    undefined,
    null,
    "BAD_USER_INPUT"
  ]) {
    assert.equal(isRejectedQuery(error), false, String(error));
  }
});

const loadRejectingList = (error) => {
  const load = createLoader({
    "@/lib/server": {
      cachedQuery: async () => {
        throw error;
      }
    },
    "@/query/schema": { GET_PRODUCTS_QUERY: "DEFAULT_QUERY" },
    "next/navigation": {
      notFound: () => {
        throw new Error("not found");
      }
    },
    "@/utils/helpers": { getLocale: ({ locale }) => locale }
  });
  return {
    ...load(resolve(src, "lib/productList.ts")),
    ...load(resolve(src, "lib/listingRobots.ts")),
    ...load(resolve(src, "utils/catalog/filters.ts"))
  };
};

const LANDING_ROUTE = {
  locale: "uk",
  category: "bong",
  type: "bonhy",
  landing: GLASS
};

test("a landing the old schema cannot filter renders an empty list", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  for (const error of [graphqlRejection(), networkRejection(400)]) {
    warn.mock.resetCalls();
    const { getInitialProductList, buildListFilters, listKey } =
      loadRejectingList(error);
    const list = await getInitialProductList({
      ...LANDING_ROUTE,
      searchParams: {}
    });
    assert.deepEqual(list, {
      key: listKey("uk", buildListFilters(LANDING_ROUTE)),
      products: [],
      pagination: { page: 1, pageSize: 24, pageCount: 0, total: 0 }
    });
    assert.equal(warn.mock.callCount(), 1);
  }
});

test("a rejected landing is logged with its filter and the refusal", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  for (const [error, refusal] of [
    [graphqlRejection(), "status n/a, code BAD_USER_INPUT"],
    [networkRejection(400), "status 400, code n/a"],
    [
      networkRejection(400, "GRAPHQL_VALIDATION_FAILED"),
      "status 400, code GRAPHQL_VALIDATION_FAILED"
    ]
  ]) {
    warn.mock.resetCalls();
    await loadRejectingList(error).getInitialProductList({
      ...LANDING_ROUTE,
      searchParams: {}
    });
    assert.equal(warn.mock.callCount(), 1);
    const line = warn.mock.calls[0].arguments.join(" ");
    assert.ok(line.includes("material=glass"), line);
    assert.ok(line.includes(refusal), line);
  }
});

test("a later page of a rejected landing is not found", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const { getInitialProductList } = loadRejectingList(graphqlRejection());
  await assert.rejects(
    getInitialProductList({ ...LANDING_ROUTE, searchParams: { page: "2" } }),
    /^Error: not found$/
  );
  assert.equal(warn.mock.callCount(), 1);
});

test("other listing failures are still thrown", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const rejected = graphqlRejection();
  await assert.rejects(
    loadRejectingList(rejected).getInitialProductList({
      locale: "uk",
      category: "bong",
      type: "bonhy",
      searchParams: {}
    }),
    (error) => error === rejected
  );
  const broken = networkRejection(500);
  await assert.rejects(
    loadRejectingList(broken).getInitialProductList({
      ...LANDING_ROUTE,
      searchParams: {}
    }),
    (error) => error === broken
  );
  assert.equal(warn.mock.callCount(), 0);
});

test("a rejected landing is not indexed", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const { getListingRobots } = loadRejectingList(graphqlRejection());
  assert.deepEqual(
    await getListingRobots({ ...LANDING_ROUTE, searchParams: {} }),
    { index: false, follow: true }
  );
  assert.equal(warn.mock.callCount(), 1);
});

const option = (value) => ({ type: "Checkbox", label: value, value });
const checkboxGroup = (generalName, values) => ({
  label: generalName,
  generalName,
  generalTypeFields: "Checkbox",
  data: values.map(option)
});
const STORED = [
  checkboxGroup("currentProduct.bong.material.in", ["glass", "acrylic"]),
  checkboxGroup("currentProduct.bong.height.in", ["to20", "from36"])
];

test("the filter hides the group the landing already fixes", () => {
  const { pageFilterGroups, facetFilters } = loadSource(
    "utils/catalog/filterFacets.ts"
  );
  const names = (scope) =>
    pageFilterGroups(STORED, [], scope, "Brand").map(
      ({ generalName }) => generalName
    );
  assert.deepEqual(names({ type: "bonhy", landing: GLASS }), [
    "currentProduct.bong.height.in"
  ]);
  assert.deepEqual(names({ type: "bonhy" }), [
    "currentProduct.bong.material.in",
    "currentProduct.bong.height.in"
  ]);
  assert.deepEqual(names({ type: "bonhy", brandSlug: "x", landing: GLASS }), [
    "currentProduct.bong.height.in"
  ]);
  assert.deepEqual(
    facetFilters(
      { category: "bong", type: "bonhy", landing: GLASS },
      ACRYLIC_URL
    ).currentProduct.bong.material,
    { eq: "glass" }
  );
});

const productsAnswer = (page = 1) => ({
  products: {
    data: [],
    meta: { pagination: { page, pageSize: 24, pageCount: 2, total: 48 } }
  }
});

const loadProductsPage = (urlFilters) => {
  const calls = [];
  const ProductSection = () => null;
  const WrapperProductWithFilter = () => null;
  const load = createLoader({
    react: {
      ...React,
      useState: (initial) => [
        typeof initial === "function" ? initial() : initial,
        () => {}
      ],
      useEffect: () => {},
      useLayoutEffect: () => {},
      useRef: (current) => ({ current }),
      useCallback: (fn) => fn
    },
    "@/componets/atoms": { Typography: () => null },
    "@/componets/molecules": { DynamicLinkListList: () => null },
    "@/componets/organisms": {
      Cards: () => null,
      ProductSection,
      WrapperProductWithFilter
    },
    "react-hot-toast": { error: () => {} },
    "next-intl": { useLocale: () => "uk" },
    "next/navigation": {
      useSearchParams: () => new URLSearchParams(),
      notFound: () => {
        throw new Error("not found");
      }
    },
    "@/hooks": {
      useGetAllSearchParams: () => urlFilters,
      useProductListCache: () => ({
        updateCache: () => {},
        invalidateCache: () => {},
        getCacheKey: () => ""
      })
    },
    "@/hooks/useListPage": { useListPage: () => 1 },
    "@/hooks/usePageHref": { usePageHref: () => () => "" },
    "@/hooks/useRunQuery": {
      useRunQuery: () => async (_query, variables) => {
        calls.push(variables);
        return productsAnswer(variables.page);
      }
    },
    "@/lib/server": { cachedQuery: async () => ({ data: productsAnswer() }) },
    "@/utils/helpers": { getLocale: ({ locale }) => locale }
  });
  return {
    calls,
    ProductSection,
    WrapperProductWithFilter,
    ...load(resolve(src, "componets/pages/ProductsPage.tsx")),
    ...load(resolve(src, "lib/productList.ts"))
  };
};

test("every list request of a landing page keeps the landing filter", async (t) => {
  globalThis.window = { location: { search: "" }, scrollY: 0 };
  t.after(() => delete globalThis.window);
  const page = loadProductsPage(ACRYLIC_URL);
  const initialList = await page.getInitialProductList({
    ...LANDING_ROUTE,
    searchParams: { "currentProduct.bong.material.in": "acrylic" }
  });
  const props = {
    label: "Glass bongs",
    category: "bong",
    type: "bonhy",
    landing: GLASS,
    initialList
  };
  const tree = page.ProductsPage(props).props.children.type(props);
  const wrapper = [tree.props.children]
    .flat(Infinity)
    .find((child) => child?.type === page.WrapperProductWithFilter);
  assert.equal(wrapper.props.children.type, page.ProductSection);
  assert.deepEqual(wrapper.props.scope.landing, GLASS);
  await wrapper.props.children.props.fetchPaginationProduct();
  await wrapper.props.fetchFilterProduct({});
  assert.equal(page.calls.length, 2);
  for (const call of page.calls) {
    assert.deepEqual(call.filters.currentProduct.bong.material, {
      eq: "glass"
    });
  }
  assert.deepEqual(ACRYLIC_URL.currentProduct.bong.material, {
    in: ["acrylic"]
  });
});

test("the products page hands the server filter flag to the wrapper", (t) => {
  globalThis.window = { location: { search: "" }, scrollY: 0 };
  t.after(() => delete globalThis.window);
  const page = loadProductsPage({});
  for (const filterMissing of [true, false, undefined]) {
    const props = {
      label: "Bongs",
      category: "bong",
      type: "bonhy",
      ...(filterMissing !== undefined && { filterMissing })
    };
    const tree = page.ProductsPage(props).props.children.type(props);
    const wrapper = [tree.props.children]
      .flat(Infinity)
      .find((child) => child?.type === page.WrapperProductWithFilter);
    assert.equal(wrapper.props.filterMissing, filterMissing);
  }
});
