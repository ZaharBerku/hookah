import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const {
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
