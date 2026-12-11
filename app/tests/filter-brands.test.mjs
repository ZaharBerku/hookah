import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const {
  filterPageCategory,
  brandFiltersForPage,
  withBrandOptions,
  withUnbrandedLabel
} = createLoader({})(resolve(src, "utils/catalog/filterBrands.ts"));

const brandGroup = (values) => ({
  label: "Виробник",
  generalName: "brand.slug.in",
  generalTypeFields: "Checkbox",
  data: values.map(([label, value]) => ({ type: "Checkbox", label, value }))
});
const priceGroup = { label: "Ціна", generalName: "price.between", data: [] };

test("the filter page key gives the category of its brands", () => {
  assert.equal(filterPageCategory("/hookah"), "hookah");
  assert.equal(filterPageCategory("/hookah/*"), "hookah");
  assert.equal(filterPageCategory("/accessory/*"), "accessory");
  assert.equal(filterPageCategory("/bong/*"), "bong");
  assert.equal(filterPageCategory("/pod/*"), "pod");
  assert.equal(filterPageCategory("/category"), null);
  assert.deepEqual(brandFiltersForPage("/tobacco"), {
    products: { category: { name: { eq: "tobacco" } } }
  });
  assert.deepEqual(brandFiltersForPage("/category"), {
    products: {
      category: {
        name: { in: ["hookah", "tobacco", "coal", "accessory", "bong"] }
      }
    }
  });
});

test("the pod scope returns pod brands and shared pages never ask for pod", () => {
  assert.deepEqual(brandFiltersForPage("/pod/pod-systemy", "pod-systemy"), {
    products: {
      category: { name: { eq: "pod" } },
      type: { slugType: { eq: "pod-systemy" } }
    }
  });
  for (const page of ["/category", "/new-products", "/search"])
    assert.ok(
      !brandFiltersForPage(page).products.category.name.in.includes("pod"),
      page
    );
});

test("brands with products are added and stored labels and order stay", () => {
  const groups = [
    priceGroup,
    brandGroup([
      ["Gramm", "gramm"],
      ["Yahya", "yahya"],
      ["Old", "gone"]
    ])
  ];
  const result = withBrandOptions(groups, [
    { name: "AROMA", slug: "aroma" },
    { name: "GRAMM", slug: "gramm" },
    { name: "YAHYA", slug: "yahya" }
  ]);
  assert.equal(result[0], priceGroup);
  assert.deepEqual(
    result[1].data.map(({ label, value }) => [label, value]),
    [
      ["Gramm", "gramm"],
      ["Yahya", "yahya"],
      ["AROMA", "aroma"]
    ]
  );
  assert.equal(result[1].data[2].type, "Checkbox");
  assert.equal(result[1].label, "Виробник");
});

test("without a brand list the stored filter is shown as it is", () => {
  const groups = [priceGroup, brandGroup([["Gramm", "gramm"]])];
  assert.equal(withBrandOptions(groups, undefined), groups);
  assert.equal(withBrandOptions(groups, []), groups);
});

test("the unbranded brand option gets the neutral label", () => {
  const groups = withBrandOptions(
    [priceGroup, brandGroup([["Hookah Store", "hookah-store"]])],
    [
      { name: "Hookah Store", slug: "hookah-store" },
      { name: "GRAMM", slug: "gramm" }
    ]
  );
  const result = withUnbrandedLabel(groups, "Без бренду");
  assert.equal(result[0], priceGroup);
  assert.deepEqual(
    result[1].data.map(({ label, value }) => [label, value]),
    [
      ["Без бренду", "hookah-store"],
      ["GRAMM", "gramm"]
    ]
  );
});

test("brand options narrow to the page type", () => {
  assert.deepEqual(brandFiltersForPage("/accessory/*", "kolbi"), {
    products: {
      category: { name: { eq: "accessory" } },
      type: { slugType: { eq: "kolbi" } }
    }
  });
  assert.deepEqual(brandFiltersForPage("/accessory/*", null), {
    products: { category: { name: { eq: "accessory" } } }
  });
});

test("brand options narrow to the sub-category", () => {
  assert.deepEqual(brandFiltersForPage("/accessory/*", "chasha", "hlyniani"), {
    products: {
      category: { name: { eq: "accessory" } },
      type: { slugType: { eq: "chasha" } },
      subtype: { slug: { eq: "hlyniani" } }
    }
  });
  assert.deepEqual(brandFiltersForPage("/accessory/*", "chasha", null), {
    products: {
      category: { name: { eq: "accessory" } },
      type: { slugType: { eq: "chasha" } }
    }
  });
});
