import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { load, src } from "./helpers/load-ts.mjs";

const json = (path) => JSON.parse(readFileSync(resolve(src, path), "utf8"));

const { POPULAR_CITIES } = load(resolve(src, "lib/popularCities.ts"));
const recorded = json("lib/popularCities.json");
const delivery = json("utils/catalog/cityDelivery.json");

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

test("the first city list is the cities the site has delivery pages for, in their order", () => {
  assert.deepEqual(
    recorded.map((city) => city.slug),
    Object.keys(delivery.cities)
  );
  for (const city of recorded) {
    assert.equal(city.deliveryCity, delivery.cities[city.slug].ref, city.slug);
  }
});

test("every city of the first list can be put in the form as it is", () => {
  assert.equal(POPULAR_CITIES.length, recorded.length);
  for (const city of POPULAR_CITIES) {
    assert.deepEqual(Object.keys(city), [
      "label",
      "value",
      "deliveryCity",
      "name",
      "area"
    ]);
    assert.match(city.value, UUID);
    assert.match(city.deliveryCity, UUID);
    assert.ok(city.label.includes(city.name), city.label);
  }
  assert.equal(
    new Set(POPULAR_CITIES.map((city) => city.value)).size,
    POPULAR_CITIES.length
  );
});
