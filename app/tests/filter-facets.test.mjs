import assert from "node:assert/strict";
import { resolve } from "node:path";
import { mock, test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const {
  MAX_FACET_GROUPS,
  MAX_FACET_VALUES,
  TOGGLES,
  applyFacetCounts,
  facetFilters,
  facetRequestGroups,
  filterToggles,
  pageFilterGroups
} = createLoader({})(resolve(src, "utils/catalog/filterFacets.ts"));
const { buildListFilters } = createLoader({})(
  resolve(src, "utils/catalog/filters.ts")
);

const option = (value, label = value) => ({ type: "Checkbox", label, value });
const priceGroup = {
  label: "Ціна",
  generalName: "price.between",
  generalTypeFields: "Slider",
  data: [{ min: 0, max: 5000 }]
};
const typeGroup = {
  label: "Тип",
  generalName: "type.slugType.in",
  generalTypeFields: "Checkbox",
  data: [option("kolbi"), option("chasha")]
};
const brandGroup = {
  label: "Виробник",
  generalName: "brand.slug.in",
  generalTypeFields: "Checkbox",
  data: [option("a", "A")]
};
const brands = [
  { name: "A", slug: "a" },
  { name: "B", slug: "b" }
];

test("filterToggles hides toggles the page preset already sets", () => {
  const fields = (scope) => filterToggles(scope).map(({ field }) => field);
  assert.deepEqual(fields({}), ["numberOf.gt", "discount.gt"]);
  assert.deepEqual(fields({ defaultFilter: { numberOf: { gt: 0 } } }), [
    "discount.gt"
  ]);
  assert.deepEqual(
    fields({ defaultFilter: { discount: { gt: 1 }, numberOf: { gt: 0 } } }),
    []
  );
  assert.deepEqual(fields({ defaultFilter: { numberOf: { gte: 3 } } }), [
    "discount.gt"
  ]);
  assert.deepEqual(
    TOGGLES.map(({ key }) => key),
    ["inStock", "onSale"]
  );
});

test("pageFilterGroups adds brands on type pages only", () => {
  const typePage = pageFilterGroups(
    [priceGroup],
    brands,
    { type: "kolbi" },
    "Виробник"
  );
  assert.equal(typePage.length, 2);
  assert.equal(typePage[0], priceGroup);
  assert.deepEqual(typePage[1], {
    label: "Виробник",
    generalName: "brand.slug.in",
    generalTypeFields: "Checkbox",
    defaultValueDropdown: true,
    data: [option("a", "A"), option("b", "B")]
  });

  const withTypes = pageFilterGroups(
    [typeGroup, priceGroup],
    brands,
    { type: "kolbi" },
    "Виробник"
  );
  assert.deepEqual(
    withTypes.map(({ generalName }) => generalName),
    ["type.slugType.in", "price.between", "brand.slug.in"]
  );

  const stored = pageFilterGroups(
    [priceGroup, brandGroup],
    brands,
    { type: "kolbi" },
    "Інше"
  );
  assert.equal(stored.length, 2);
  assert.equal(stored[1].label, "Виробник");
  assert.deepEqual(
    stored[1].data.map(({ value }) => value),
    ["a", "b"]
  );

  const brandPage = pageFilterGroups(
    [priceGroup, brandGroup],
    brands,
    { type: "kolbi", brandSlug: "a" },
    "Виробник"
  );
  assert.deepEqual(brandPage, [priceGroup]);

  const categoryPage = pageFilterGroups([priceGroup], brands, {}, "Виробник");
  assert.deepEqual(categoryPage, [priceGroup]);

  const noBrands = pageFilterGroups(
    [priceGroup],
    [],
    { type: "kolbi" },
    "Виробник"
  );
  assert.deepEqual(noBrands, [priceGroup]);
});

test("facetFilters are the filters the product list sends", () => {
  const scope = {
    category: "accessory",
    type: "kolbi",
    brandSlug: "a",
    defaultFilter: { numberOf: { gt: 0 } }
  };
  const values = { discount: { gt: 0 }, price: { between: [1, 2] } };
  assert.deepEqual(
    facetFilters(scope, values),
    buildListFilters({ ...scope, urlFilters: values })
  );
});

test("facetRequestGroups skips the slider", () => {
  const groups = [priceGroup, typeGroup, { ...brandGroup, data: [] }];
  assert.deepEqual(facetRequestGroups(groups, filterToggles({})), [
    { field: "numberOf.gt", values: [0] },
    { field: "discount.gt", values: [0] },
    { field: "type.slugType.in", values: ["kolbi", "chasha"] }
  ]);
  assert.deepEqual(facetRequestGroups([priceGroup], []), []);
});

test("applyFacetCounts hides zero options unless selected", () => {
  const groups = [priceGroup, typeGroup, brandGroup];
  assert.equal(applyFacetCounts(groups, null, {}), groups);

  const counts = {
    "type.slugType.in": { kolbi: 3, chasha: 0 },
    "brand.slug.in": { a: 0 }
  };
  assert.deepEqual(applyFacetCounts(groups, counts, {}), [
    priceGroup,
    { ...typeGroup, data: [{ ...option("kolbi"), count: 3 }] }
  ]);
  assert.deepEqual(
    applyFacetCounts(groups, counts, {
      type: { slugType: { in: ["chasha"] } },
      brand: { slug: { in: ["a"] } }
    }),
    [
      priceGroup,
      {
        ...typeGroup,
        data: [
          { ...option("kolbi"), count: 3 },
          { ...option("chasha"), count: 0 }
        ]
      },
      { ...brandGroup, data: [{ ...option("a", "A"), count: 0 }] }
    ]
  );
  const sizes = {
    label: "Розмір",
    generalName: "currentProduct.coal.size.in",
    generalTypeFields: "Checkbox",
    data: [option("25"), option(26)]
  };
  assert.deepEqual(
    applyFacetCounts(
      [sizes],
      { "currentProduct.coal.size.in": { 25: 0, 26: 4 } },
      { currentProduct: { coal: { size: { in: [25] } } } }
    ),
    [
      {
        ...sizes,
        data: [
          { ...option("25"), count: 0 },
          { ...option(26), count: 4 }
        ]
      }
    ]
  );
});

test("applyFacetCounts keeps zero options while counts are stale", () => {
  const counts = { "type.slugType.in": { kolbi: 0, chasha: 2 } };
  assert.deepEqual(applyFacetCounts([typeGroup], counts, {}, true), [
    {
      ...typeGroup,
      data: [
        { ...option("kolbi"), count: 0, countStale: true },
        { ...option("chasha"), count: 2, countStale: true }
      ]
    }
  ]);
  assert.deepEqual(applyFacetCounts([typeGroup], counts, {}), [
    { ...typeGroup, data: [{ ...option("chasha"), count: 2 }] }
  ]);
});

test("facetRequestGroups stays within the CMS limits", () => {
  assert.equal(MAX_FACET_GROUPS, 12);
  assert.equal(MAX_FACET_VALUES, 200);
  const checkbox = (index, size) => ({
    generalName: `type.slugType${index}.in`,
    generalTypeFields: "Checkbox",
    data: Array.from({ length: size }, (_, value) =>
      option(`${index}-${value}`)
    )
  });
  const many = facetRequestGroups(
    Array.from({ length: 20 }, (_, index) => checkbox(index, 1)),
    filterToggles({})
  );
  assert.equal(many.length, 12);
  assert.deepEqual(
    many.slice(0, 3).map(({ field }) => field),
    ["numberOf.gt", "discount.gt", "type.slugType0.in"]
  );
  assert.equal(many[11].field, "type.slugType9.in");

  const wide = facetRequestGroups(
    [checkbox(0, 150), checkbox(1, 100), checkbox(2, 5)],
    filterToggles({})
  );
  assert.deepEqual(
    wide.map(({ field, values }) => [field, values.length]),
    [
      ["numberOf.gt", 1],
      ["discount.gt", 1],
      ["type.slugType0.in", 150],
      ["type.slugType1.in", 48]
    ]
  );
  assert.deepEqual(wide[3].values.slice(0, 2), ["1-0", "1-1"]);
});

const loadFacets = (cachedQuery) =>
  createLoader({ "@/lib/server": { cachedQuery } })(
    resolve(src, "lib/filterFacets.ts")
  );

const facetRequest = {
  locale: "uk",
  filters: { category: { name: { eq: "hookah" } } },
  groups: [
    { field: "numberOf.gt", values: [0] },
    { field: "brand.slug.in", values: ["alpha", "бета"] }
  ]
};

test("loadFilterFacets maps counts by field and value", async () => {
  const asked = [];
  const { loadFilterFacets } = loadFacets(async (options) => {
    asked.push(options.variables);
    return {
      data: {
        productFacets: {
          total: 7,
          groups: [
            { field: "numberOf.gt", counts: [{ value: 0, count: 5 }] },
            {
              field: "brand.slug.in",
              counts: [
                { value: "alpha", count: 3 },
                { value: "бета", count: 0 }
              ]
            }
          ]
        }
      }
    };
  });
  assert.deepEqual(await loadFilterFacets(facetRequest), {
    total: 7,
    counts: {
      "numberOf.gt": { 0: 5 },
      "brand.slug.in": { alpha: 3, бета: 0 }
    }
  });
  assert.deepEqual(asked, [facetRequest]);
});

test("loadFilterFacets returns null on error or timeout", async () => {
  const log = mock.method(console, "error", () => {});
  const failing = loadFacets(async () => {
    throw new Error("boom");
  });
  assert.equal(await failing.loadFilterFacets(facetRequest), null);

  mock.timers.enable({ apis: ["setTimeout"] });
  let signal;
  const hanging = loadFacets((options) => {
    signal = options.signal;
    return new Promise(() => {});
  });
  const pending = hanging.loadFilterFacets(facetRequest);
  assert.ok(signal instanceof AbortSignal);
  mock.timers.tick(2999);
  assert.equal(signal.aborted, false);
  mock.timers.tick(1);
  assert.equal(signal.aborted, true);
  assert.equal(await pending, null);
  mock.timers.reset();
  assert.equal(log.mock.callCount(), 2);
  log.mock.restore();
});

test("parseFacetRequest rejects bad input", () => {
  const { parseFacetRequest } = loadFacets(async () => ({}));
  assert.deepEqual(parseFacetRequest(facetRequest), facetRequest);
  const bad = [
    null,
    [],
    "x",
    { ...facetRequest, locale: "en" },
    { ...facetRequest, filters: [] },
    { ...facetRequest, filters: null },
    { ...facetRequest, filters: { secret: { eq: 1 } } },
    { ...facetRequest, groups: {} },
    { ...facetRequest, groups: [{ field: "secret.in", values: [] }] },
    { ...facetRequest, groups: [{ field: 3, values: [] }] },
    { ...facetRequest, groups: [{ field: "brand.slug.in", values: "a" }] },
    {
      ...facetRequest,
      groups: [{ field: "brand.slug.in", values: [{ eq: "a" }] }]
    },
    { ...facetRequest, groups: [{ field: "brand.slug.in", values: [null] }] },
    {
      ...facetRequest,
      groups: Array.from({ length: 13 }, () => ({
        field: "brand.slug.in",
        values: ["a"]
      }))
    },
    {
      ...facetRequest,
      groups: [
        { field: "brand.slug.in", values: Array(150).fill("a") },
        { field: "type.slugType.in", values: Array(51).fill("b") }
      ]
    }
  ];
  for (const body of bad) {
    assert.equal(parseFacetRequest(body), null, JSON.stringify(body));
  }
  assert.ok(
    parseFacetRequest({
      ...facetRequest,
      groups: [{ field: "brand.slug.in", values: Array(200).fill("a") }]
    })
  );
});

test("parseFacetRequest coerces numeric strings on numeric fields", () => {
  const { parseFacetRequest } = loadFacets(async () => ({}));
  const parsed = parseFacetRequest({
    ...facetRequest,
    groups: [
      { field: "price.in", values: ["40", " 12.5 ", "abc", 7, true] },
      { field: "numberOf.gt", values: ["0"] },
      { field: "brand.slug.in", values: ["40"] },
      { field: "details.size.in", values: ["25"] }
    ]
  });
  assert.deepEqual(parsed.groups, [
    { field: "price.in", values: [40, 12.5, "abc", 7, true] },
    { field: "numberOf.gt", values: [0] },
    { field: "brand.slug.in", values: ["40"] },
    { field: "details.size.in", values: [25] }
  ]);
});

test("loadFilterFacets treats malformed counts as a failure", async () => {
  const log = mock.method(console, "error", () => {});
  const answers = [
    { total: "7", groups: [] },
    { total: 7, groups: null },
    { total: 7, groups: [{ field: "price.in", counts: null }] },
    {
      total: 7,
      groups: [{ field: "price.in", counts: [{ value: 40, count: "3" }] }]
    },
    {
      total: 7,
      groups: [{ field: "price.in", counts: [{ value: 40 }] }]
    }
  ];
  for (const productFacets of answers) {
    const { loadFilterFacets } = loadFacets(async () => ({
      data: { productFacets }
    }));
    assert.equal(
      await loadFilterFacets(facetRequest),
      null,
      JSON.stringify(productFacets)
    );
  }
  assert.equal(log.mock.callCount(), answers.length);
  log.mock.restore();
});

const loadFacetsRoute = ({ facets = null, asked = [] } = {}) =>
  createLoader({
    "@/utils/helpers/getClientIp": { getClientIp: () => "203.0.113.1" },
    "@/lib/filterFacets": {
      parseFacetRequest: loadFacets(async () => ({})).parseFacetRequest,
      loadFilterFacets: async (request) => {
        asked.push(request);
        return facets;
      }
    }
  })(resolve(src, "app/api/filter-facets/route.ts"));

const postFacets = (POST, body) =>
  POST(
    new Request("https://x.example/api/filter-facets", {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body)
    })
  );

test("route answers facets null when the loader fails", async () => {
  const asked = [];
  const { POST, dynamic } = loadFacetsRoute({ asked });
  assert.equal(dynamic, "force-dynamic");
  const response = await postFacets(POST, facetRequest);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { facets: null });
  assert.deepEqual(asked, [facetRequest]);

  const facets = { total: 2, counts: { "numberOf.gt": { 0: 2 } } };
  const ok = await postFacets(loadFacetsRoute({ facets }).POST, facetRequest);
  assert.deepEqual(await ok.json(), { facets });
});

test("route rejects an invalid body with 400", async () => {
  const asked = [];
  const { POST } = loadFacetsRoute({ asked });
  const oversized = {
    ...facetRequest,
    filters: { name: { eq: "я".repeat(4000) } }
  };
  for (const body of ["{", { ...facetRequest, locale: "en" }, oversized]) {
    const response = await postFacets(POST, body);
    assert.equal(response.status, 400);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { facets: null });
  }
  assert.deepEqual(asked, []);
});

test("route rate limits each client", async () => {
  const asked = [];
  const { POST } = loadFacetsRoute({ asked });
  for (let index = 0; index < 300; index++) {
    assert.equal((await postFacets(POST, facetRequest)).status, 200);
  }
  const limited = await postFacets(POST, facetRequest);
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get("retry-after")) > 0);
  assert.equal(asked.length, 300);
});

test("facetFilters keeps the sub-category scope", () => {
  assert.deepEqual(
    facetFilters(
      { category: "accessory", type: "chasha", subtype: "hlyniani" },
      { numberOf: { gt: 0 } }
    ).subtype,
    { slug: { eq: "hlyniani" } }
  );
});
