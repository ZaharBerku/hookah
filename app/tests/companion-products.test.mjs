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
      category: "tobacco",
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

const { selectCompanions } = createLoader({})(
  `${src}lib/companionSelection.ts`
);
const companion = (compositeId) => ({
  ...row({ compositeId }),
  href: `/uk/x/${compositeId}`
});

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
      readFileSync(
        new URL(`../messages/${locale}.json`, import.meta.url),
        "utf8"
      )
    );
    for (const key of ["heading", "add", "added"]) {
      assert.equal(
        typeof messages.CompanionProducts?.[key],
        "string",
        `${locale} ${key}`
      );
      assert.ok(messages.CompanionProducts[key].length > 0);
    }
    assert.match(messages.CompanionProducts.add, /\{name\}/);
  }
});

const ROUTE = `${src}app/api/companions/[locale]/[compositeId]/route.ts`;

const loadRoute = ({
  parts = [],
  companions = [],
  asked = [],
  clientIp = () => "203.0.113.1"
} = {}) =>
  createLoader({
    "@/utils/helpers/getClientIp": { getClientIp: () => clientIp() },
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
  category: "accessory",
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
    companions: ["3-c", "4-d", "5-e", "6-f", "7-g", "8-h", "9-i", "10-j"].map(
      companion
    )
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
    category: "accessory",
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
              ...row({
                category: "hookah",
                brandSlug: "x",
                compositeId: "5-y"
              }),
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
  assert.equal(result.category, "hookah");
  assert.equal(result.price, 250);
  assert.equal(result.discount, 5);
  assert.equal(result.inStock, false);
});

test("route drops items priced at zero or below", async () => {
  const { GET } = loadRoute({
    parts: [{ ...part("1-a"), price: 0 }, part("2-b")],
    companions: [
      { ...companion("3-c"), price: 0 },
      { ...companion("4-d"), price: -5 },
      companion("5-e")
    ]
  });
  const { items } = await (await callRoute(GET, "uk", "443-cola")).json();
  assert.deepEqual(
    items.map((item) => item.compositeId),
    ["2-b", "5-e"]
  );
});

test("route drops the source product", async () => {
  const { GET } = loadRoute({
    parts: [part("443-cola"), part("2-b")],
    companions: [companion("443-old-name"), companion("5-e")]
  });
  const { items } = await (await callRoute(GET, "uk", "443-cola")).json();
  assert.deepEqual(
    items.map((item) => item.compositeId),
    ["2-b", "5-e"]
  );
});

test("route sends no-store for an empty answer", async () => {
  const { GET } = loadRoute({ parts: [part("1-a", false)], companions: [] });
  const response = await callRoute(GET, "uk", "443-cola");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { items: [] });
});

test("route rate limits each client before asking the CMS", async () => {
  const asked = [];
  let ip = "203.0.113.7";
  const { GET } = loadRoute({ asked, clientIp: () => ip });
  for (let index = 0; index < 60; index++) {
    assert.equal((await callRoute(GET, "uk", `${index + 1}-x`)).status, 200);
  }
  const callsBefore = asked.length;
  const limited = await callRoute(GET, "uk", "999-x");
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get("retry-after")) > 0);
  assert.equal(asked.length, callsBefore);
  ip = "203.0.113.8";
  assert.equal((await callRoute(GET, "uk", "999-x")).status, 200);
});
