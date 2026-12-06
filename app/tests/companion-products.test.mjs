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

const ROUTE = `${src}app/api/companions/[locale]/[compositeId]/route.ts`;

const loadRoute = ({ parts = [], companions = [], asked = [] } = {}) =>
  createLoader({
    "@/lib/compatibleParts": {
      loadCompatibleParts: async (...args) => {
        asked.push(["parts", ...args]);
        return parts;
      }
    },
    "@/lib/companionProducts": {
      loadCompanionProducts: async (...args) => {
        asked.push(["companions", ...args]);
        return companions;
      }
    }
  })(ROUTE);

const part = (compositeId, inStock = true) => ({
  compositeId,
  href: `/uk/hookah/x/${compositeId}`,
  name: `Part ${compositeId}`,
  fit: "32 mm",
  inStock,
  imageUrl: null,
  price: 100,
  discount: 10
});

const callRoute = (GET, locale, compositeId) =>
  GET(new Request("https://x.example"), { params: { locale, compositeId } });

test("route orders compatible parts before companions and dedupes", async () => {
  const asked = [];
  const { GET } = loadRoute({
    asked,
    parts: [part("1-a"), part("2-b", false), part("3-c")],
    companions: ["3-c", "4-d", "5-e", "6-f", "7-g", "8-h", "9-i", "10-j"].map(companion)
  });
  const response = await callRoute(GET, "uk", "443-cola");
  assert.equal(response.status, 200);
  assert.equal(
    response.headers.get("cache-control"),
    "public, s-maxage=300, stale-while-revalidate=600"
  );
  const { items } = await response.json();
  assert.deepEqual(
    items.map((item) => item.compositeId),
    ["1-a", "3-c", "4-d", "5-e", "6-f", "7-g", "8-h", "9-i"]
  );
  assert.deepEqual(items[0], {
    compositeId: "1-a",
    href: "/uk/hookah/x/1-a",
    name: "Part 1-a",
    imageUrl: null,
    price: 100,
    discount: 10
  });
  assert.deepEqual(asked, [
    ["parts", "443-cola", "uk"],
    ["companions", "443-cola", "uk"]
  ]);
});

test("route rejects zz locale with 400", async () => {
  const asked = [];
  const { GET } = loadRoute({ asked });
  const response = await callRoute(GET, "zz", "443-cola");
  assert.equal(response.status, 400);
  assert.deepEqual(asked, []);
});

test("route rejects a non-numeric compositeId with 400", async () => {
  const asked = [];
  const { GET } = loadRoute({ asked });
  const response = await callRoute(GET, "ru", "cola");
  assert.equal(response.status, 400);
  assert.deepEqual(asked, []);
});

test("compatible parts carry price and discount", async () => {
  const { loadCompatibleParts } = createLoader({
    "@/lib/server": {
      cachedQuery: async () => ({
        data: {
          compatibleParts: [
            {
              ...row({ category: "hookah", brandSlug: "x", compositeId: "5-y" }),
              fit: "32 mm",
              inStock: false,
              discount: 5
            }
          ]
        }
      })
    },
    "@/utils/helpers/replaceS3WithCDN": { replaceS3WithCDN: (url) => url }
  })(`${src}lib/compatibleParts.ts`);
  const [result] = await loadCompatibleParts("1-a", "uk");
  assert.equal(result.price, 250);
  assert.equal(result.discount, 5);
  assert.equal(result.inStock, false);
});
