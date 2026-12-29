import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const load = createLoader({});
const registry = load(resolve(src, "utils/catalog/catalogLandings.ts"));
const { POD_LANDINGS } = load(resolve(src, "utils/catalog/pod.ts"));
const { landingTotalsVariables } = load(resolve(src, "query/landingTotals.ts"));
const messages = JSON.parse(
  readFileSync(new URL("../messages/uk.json", import.meta.url))
);

const slugsOf = (type) => POD_LANDINGS[type].map(({ slug }) => slug);
const allSlugs = [...slugsOf("pod-systemy"), ...slugsOf("kartrydzhi")];

const brandKeys = (node, found = new Set()) => {
  if (node === null || typeof node !== "object") return found;
  for (const [key, value] of Object.entries(node)) {
    if (key === "Brands" && value && typeof value === "object")
      Object.keys(value).forEach((slug) => found.add(slug));
    brandKeys(value, found);
  }
  return found;
};

test("pod landing slugs are unique and clash with no brand", () => {
  assert.equal(allSlugs.length, 6);
  assert.equal(new Set(allSlugs).size, 6);
  const brands = brandKeys(messages);
  const addLinks = (items) =>
    items.forEach(({ link, list }) => {
      if (typeof link === "string")
        brands.add(link.split("/").filter(Boolean).at(-1));
      if (Array.isArray(list)) addLinks(list);
    });
  addLinks(messages.Nav.menu);
  for (const slug of allSlugs) assert.ok(!brands.has(slug), slug);
});

test("pod landings fix their own filter and keep the type", () => {
  const button = registry.landingListFilters(
    registry.catalogLandingOf("pod", "z-knopkoiu")
  );
  assert.deepEqual(button.currentProduct.pod.activation, {
    in: ["button", "both"]
  });
  assert.equal(button.type.slugType.eq, "pod-systemy");
  assert.deepEqual(
    registry.landingListFilters(registry.catalogLandingOf("pod", "do-500-hrn"))
      .price,
    { lte: 500 }
  );
  assert.deepEqual(
    registry.landingListFilters(
      registry.catalogLandingOf("pod", "do-500-hrn"),
      { price: { between: [100, 900] } }
    ).price,
    { lte: 500 }
  );
  assert.deepEqual(
    registry.landingListFilters(
      registry.catalogLandingOf("cartridge", "0-6-om")
    ).currentProduct.pod.resistanceOhm,
    { eq: 0.6 }
  );
});

test("the pod sections resolve by category and type", () => {
  assert.equal(
    registry.landingSectionOf({ category: "pod", type: "pod-systemy" }),
    "pod"
  );
  assert.equal(
    registry.landingSectionOf({ category: "pod", type: "kartrydzhi" }),
    "cartridge"
  );
  assert.deepEqual([...registry.landingCities("pod")], registry.CITY_SLUGS);
  assert.deepEqual([...registry.landingCities("cartridge")], []);
});

test("landing totals carry an alias for every new pod landing", () => {
  const variables = landingTotalsVariables("uk");
  const podIndexes = registry.CATALOG_LANDINGS.flatMap((landing, index) =>
    ["pod", "cartridge"].includes(landing.section) ? [index] : []
  );
  assert.equal(podIndexes.length, allSlugs.length + registry.CITY_SLUGS.length);
  for (const index of podIndexes) assert.ok(`l${index}` in variables);
});
