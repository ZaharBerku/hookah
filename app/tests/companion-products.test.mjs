import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mock, test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const load = (cachedQuery) =>
  createLoader({
    "@/lib/server": { cachedQuery },
    "@/utils/helpers/replaceS3WithCDN": { replaceS3WithCDN: (url) => url }
  })(`${src}lib/companionProducts.ts`);

const row = (overrides) => ({
  name: "Swipe",
  inStock: true,
  imageUrl: "https://cdn.test/a.jpg",
  compositeId: "706-x",
  category: "tobacco",
  brandSlug: "swipe",
  typeSlug: null,
  price: 250,
  discount: null,
  ...overrides
});

const quiet = () => mock.method(console, "error", () => {});

test("maps rows to canonical hrefs including tobacco", async () => {
  const { loadCompanionProducts } = load(async () => ({
    data: { companionProducts: [row({})] }
  }));
  assert.deepEqual(await loadCompanionProducts("1-a", "uk"), [
    {
      compositeId: "706-x",
      href: "/uk/tobacco/swipe/706-x",
      name: "Swipe",
      imageUrl: "https://cdn.test/a.jpg",
      price: 250,
      discount: null
    }
  ]);
});

test("drops rows with an invalid product path", async () => {
  const { loadCompanionProducts } = load(async () => ({
    data: {
      companionProducts: [row({ category: "", brandSlug: "" }), row({})]
    }
  }));
  const result = await loadCompanionProducts("1-a", "uk");
  assert.equal(result.length, 1);
  assert.equal(result[0].compositeId, "706-x");
});

test("returns [] when the query throws", async () => {
  const log = quiet();
  const { loadCompanionProducts } = load(async () => {
    throw new Error("boom");
  });
  assert.deepEqual(await loadCompanionProducts("1-a", "uk"), []);
  log.mock.restore();
});

test("returns [] when the query times out", async () => {
  const log = quiet();
  mock.timers.enable({ apis: ["setTimeout"] });
  const { loadCompanionProducts } = load(() => new Promise(() => {}));
  const pending = loadCompanionProducts("1-a", "uk");
  mock.timers.tick(4000);
  assert.deepEqual(await pending, []);
  mock.timers.reset();
  log.mock.restore();
});

const { selectCompanions } = createLoader({})(`${src}lib/companionSelection.ts`);
const companion = (compositeId) => ({ ...row({ compositeId }), href: `/uk/x/${compositeId}` });

test("selectCompanions excludes compatible parts", () => {
  const items = ["a", "b", "c", "d", "e"].map(companion);
  assert.deepEqual(
    selectCompanions(items, ["a"]).map((item) => item.compositeId),
    ["b", "c", "d", "e"]
  );
});

test("selectCompanions caps at 4", () => {
  const items = ["a", "b", "c", "d", "e", "f"].map(companion);
  assert.deepEqual(
    selectCompanions(items, []).map((item) => item.compositeId),
    ["a", "b", "c", "d"]
  );
});

test("messages have both locales", () => {
  for (const locale of ["uk", "ru"]) {
    const messages = JSON.parse(
      readFileSync(new URL(`../messages/${locale}.json`, import.meta.url), "utf8")
    );
    for (const key of ["heading", "add", "added"]) {
      assert.equal(typeof messages.CompanionProducts?.[key], "string", `${locale} ${key}`);
      assert.ok(messages.CompanionProducts[key].length > 0);
    }
    assert.match(messages.CompanionProducts.add, /\{name\}/);
  }
});
