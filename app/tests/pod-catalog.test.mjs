import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const load = createLoader({});
const lib = (path) => load(resolve(src, path));

const relation = (attributes) => ({ data: { attributes } });
const product = ({
  category = "pod",
  type = "pod-systemy",
  brand = "elf-bar",
  compositeId = "301-elfx"
} = {}) => ({
  compositeId,
  category: relation({ name: category }),
  type: type ? relation({ slugType: type }) : { data: null },
  brand: relation({ slug: brand, name: "Elf Bar" })
});

test("pod is a catalog category with its own listing namespace", () => {
  const { CATALOG_CATEGORIES, listingNamespace, NO_PROMO_CATEGORIES } = lib(
    "utils/catalog/categories.ts"
  );
  assert.ok(CATALOG_CATEGORIES.includes("pod"));
  assert.equal(listingNamespace("pod"), "Pod");
  assert.deepEqual([...NO_PROMO_CATEGORIES], ["pod"]);
  assert.equal(lib("utils/types/enum.ts").Category.POD, "pod");
});

test("a pod product path includes its type", () => {
  const { getProductPath } = lib("utils/seo/productPath.ts");
  assert.deepEqual(getProductPath(product()), [
    "pod",
    "pod-systemy",
    "elf-bar",
    "301-elfx"
  ]);
  assert.equal(getProductPath(product({ type: null })), undefined);
});

test("pod product URLs are four segments deep", () => {
  const { parseProductUrl } = lib("utils/seo/productRoute.ts");
  assert.deepEqual(
    parseProductUrl("/uk/pod/kartrydzhi/elf-bar/302-elfx-cartridge"),
    {
      locale: "uk",
      path: ["pod", "kartrydzhi", "elf-bar", "302-elfx-cartridge"]
    }
  );
  assert.equal(parseProductUrl("/uk/pod/kartrydzhi/302-x"), undefined);
});

test("pod description links target only pod pages", () => {
  const { getDescriptionLinkTargets } = lib("utils/seo/descriptionLinks.ts");
  const targets = getDescriptionLinkTargets("uk", product());
  assert.ok(targets.some(({ href }) => href === "/uk/pod/pod-systemy"));
  const hookah = getDescriptionLinkTargets("uk", {
    compositeId: "1-x",
    category: relation({ name: "hookah" }),
    type: { data: null },
    brand: relation({ slug: "x", name: "X" })
  });
  assert.ok(!hookah.some(({ href }) => href.includes("/pod")));
});

test("pod filters parse numeric and boolean values", () => {
  const { parseFilterParams } = lib("utils/catalog/filters.ts");
  assert.deepEqual(
    parseFilterParams([["currentProduct.pod.resistanceOhm.in", "0.6,0.8"]]),
    { currentProduct: { pod: { resistanceOhm: { in: [0.6, 0.8] } } } }
  );
  assert.deepEqual(
    parseFilterParams([["currentProduct.pod.screen.in", "true"]]),
    { currentProduct: { pod: { screen: { in: [true] } } } }
  );
});

test("the sale toggle is hidden for pod", () => {
  const { filterToggles } = lib("utils/catalog/filterFacets.ts");
  assert.deepEqual(
    filterToggles({ category: "pod" }).map(({ key }) => key),
    ["inStock"]
  );
  assert.deepEqual(
    filterToggles({ category: "hookah" }).map(({ key }) => key),
    ["inStock", "onSale"]
  );
});
