import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { join } from "node:path";
import { test } from "node:test";

import {
  createCatalogState,
  createIncrementalCache,
  withCatalogState
} from "./support/catalog-state.mjs";
import { createLoader, src } from "./support/load-tsx.mjs";
import { runInRender } from "./support/next-store.mjs";

globalThis.AsyncLocalStorage ??= AsyncLocalStorage;

const REVIEWS = {
  total: 2,
  average: 4.5,
  reviews: [
    {
      id: "2",
      rating: 5,
      text: "Тягне чудово",
      firstName: "Олена",
      lastName: "Коваль",
      createdAt: "2026-12-18T10:00:00.000Z"
    },
    {
      id: "1",
      rating: 4,
      text: null,
      firstName: "Іван",
      lastName: "Петренко",
      createdAt: "2026-12-17T10:00:00.000Z"
    }
  ]
};

const setUp = () => {
  const incrementalCache = createIncrementalCache();
  const catalog = createCatalogState();
  const calls = [];
  let answer = () => ({ productReviews: REVIEWS });
  globalThis.fetch = withCatalogState(catalog, async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    const next = answer(body.variables);
    if (next instanceof Error) throw next;
    return Response.json({ data: next });
  });
  const load = createLoader({});
  const state = load(join(src, "lib/catalogState.ts"));
  const render = (callback, { isr = false } = {}) => {
    const store = {
      incrementalCache,
      urlPathname: "/uk/hookah/amy/amy-1",
      isStaticGeneration: isr,
      nextFetchId: 1
    };
    render.last = store;
    return runInRender(store, callback);
  };
  return {
    ...load(join(src, "lib/reviews.ts")),
    calls,
    incrementalCache,
    render,
    answer: (next) => {
      answer = next;
    },
    publish: (change) => {
      catalog.publish(change);
      state.resetCatalogStateForTests();
    }
  };
};

const storedReviewReads = (incrementalCache) =>
  [...incrementalCache.entries.keys()]
    .map((key) => JSON.parse(key))
    .filter(
      (key) =>
        key[0] === "catalog-v4" &&
        key.some((part) => /query GetProductReviews/.test(String(part)))
    );

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

const originalFetch = globalThis.fetch;
test.afterEach(() => {
  globalThis.fetch = originalFetch;
});

test("reviews are on for every category until one is listed", () => {
  const { REVIEWS_OFF_CATEGORIES, reviewsEnabled } = createLoader({})(
    join(src, "utils/catalog/reviews.ts")
  );
  assert.deepEqual(REVIEWS_OFF_CATEGORIES, []);
  for (const category of ["pod", "hookah", "tobacco", null, undefined]) {
    assert.equal(reviewsEnabled(category), true, String(category));
  }
});

test("a card shows a rating only when someone reviewed the product", () => {
  const { cardRating } = createLoader({})(
    join(src, "utils/catalog/reviews.ts")
  );
  const category = { data: { attributes: { name: "hookah" } } };
  assert.equal(cardRating({ ratingCount: 0, ratingAverage: null }), null);
  assert.equal(cardRating({ ratingCount: 0, ratingAverage: "4.3" }), null);
  assert.equal(cardRating({}), null);
  assert.equal(cardRating(undefined), null);
  assert.deepEqual(
    cardRating({ ratingCount: 3, ratingAverage: "4.3", category }),
    { average: 4.3, count: 3 }
  );
  assert.deepEqual(cardRating({ ratingCount: 1, ratingAverage: 5 }), {
    average: 5,
    count: 1
  });
  assert.equal(cardRating({ ratingCount: 2, ratingAverage: null }), null);
});

test("a card of a category with reviews turned off shows no rating", () => {
  const { cardRating, reviewsEnabled } = createLoader({})(
    join(src, "utils/catalog/reviews.ts")
  );
  const rated = (name) => ({
    ratingCount: 3,
    ratingAverage: "4.3",
    category: { data: { attributes: { name } } }
  });
  assert.equal(cardRating(rated("pod"), ["pod"]), null);
  assert.deepEqual(cardRating(rated("hookah"), ["pod"]), {
    average: 4.3,
    count: 3
  });
  assert.deepEqual(cardRating(rated("pod")), { average: 4.3, count: 3 });
  assert.equal(reviewsEnabled("pod", ["pod"]), false);
  assert.equal(reviewsEnabled("pod"), true);
});

test("a product's reviews are read once per publication of that product", async () => {
  const { loadProductReviews, calls, render, answer, publish } = setUp();
  const read = () => render(() => loadProductReviews("amy-1", 101));
  assert.deepEqual(await read(), REVIEWS);
  await settle();
  assert.deepEqual(await read(), REVIEWS);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].variables, { odId: 101, start: 0, limit: 5 });
  assert.equal(calls[0].operationName, "GetProductReviews");
  assert.doesNotMatch(calls[0].query, /phone/i);

  publish({ products: [{ odId: 909, compositeId: "909-other" }] });
  assert.deepEqual(await read(), REVIEWS);
  await settle();
  assert.equal(calls.length, 1);

  const updated = { ...REVIEWS, total: 3, average: 4.3 };
  answer(() => ({ productReviews: updated }));
  publish({ products: [{ odId: 101, compositeId: "amy-1" }] });
  // A dynamic request gets the last answer while the new one loads.
  await read();
  await settle();
  assert.deepEqual(await read(), updated);
  assert.equal(calls.length, 2);
});

test("a product without reviews is stored like any other answer", async () => {
  const { loadProductReviews, calls, render, answer } = setUp();
  const empty = { total: 0, average: null, reviews: [] };
  answer(() => ({ productReviews: empty }));
  const read = () => render(() => loadProductReviews("amy-2", 102));
  assert.deepEqual(await read(), empty);
  await settle();
  assert.deepEqual(await read(), empty);
  assert.equal(calls.length, 1);
});

test("a failed read is not stored as a product without reviews", async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  const { loadProductReviews, calls, render, answer, incrementalCache } =
    setUp();
  answer(() => new Error("Strapi is down"));
  const read = (options) =>
    render(() => loadProductReviews("amy-3", 103), options);
  assert.equal(await read({ isr: true }), null);
  assert.equal(render.last.revalidate, 60);
  await settle();
  assert.deepEqual(storedReviewReads(incrementalCache), []);
  answer(() => ({ productReviews: REVIEWS }));
  assert.deepEqual(await read({ isr: true }), REVIEWS);
  assert.equal(render.last.revalidate, undefined);
  assert.ok(calls.length >= 2);
  await settle();
  assert.equal(storedReviewReads(incrementalCache).length, 1);
});

test("a page reads reviews only for a product with a rating count and a valid number", async () => {
  const { loadPageReviews, calls, render } = setUp();
  const product = (fields) => ({
    compositeId: "amy-5",
    odId: 105,
    ratingCount: 2,
    category: { data: { attributes: { name: "hookah" } } },
    ...fields
  });
  const empty = { total: 0, average: null, reviews: [] };
  for (const fields of [
    { ratingCount: 0 },
    { ratingCount: null },
    { ratingCount: undefined },
    { ratingCount: "2" },
    { ratingCount: -1 },
    { ratingCount: 1.5 },
    { odId: "105" },
    { odId: null },
    { odId: 1.5 },
    { odId: 0 },
    { odId: 2147483648 }
  ]) {
    const label = JSON.stringify(fields);
    assert.deepEqual(
      await render(() => loadPageReviews(product(fields))),
      empty,
      label
    );
  }
  assert.equal(calls.length, 0);
  assert.deepEqual(await render(() => loadPageReviews(product({}))), REVIEWS);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].variables, { odId: 105, start: 0, limit: 5 });
});

test("a reviews read that hangs gives up after four seconds like a failed one", async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let degraded = 0;
  const { loadPageReviews } = createLoader({
    "@/lib/server": { cachedQuery: () => new Promise(() => {}) },
    "@/lib/catalogRead": {
      markCatalogDegraded: () => (degraded += 1),
      productPageTag: (compositeId) => `catalog:c:${compositeId}`
    }
  })(join(src, "lib/reviews.ts"));
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  let result;
  loadPageReviews({
    compositeId: "amy-6",
    odId: 106,
    ratingCount: 2,
    category: { data: { attributes: { name: "hookah" } } }
  }).then((value) => (result = value));
  await flush();
  t.mock.timers.tick(3999);
  await flush();
  assert.equal(result, undefined);
  assert.equal(degraded, 0);
  t.mock.timers.tick(1);
  await flush();
  assert.equal(result, null);
  assert.equal(degraded, 1);
});

test("the reviews read is refreshed with its product page", async () => {
  const seen = [];
  const { loadProductReviews } = createLoader({
    "@/lib/server": {
      cachedQuery: async (options) => {
        seen.push(options);
        return { data: { productReviews: REVIEWS }, loading: false };
      }
    }
  })(join(src, "lib/reviews.ts"));
  assert.deepEqual(await loadProductReviews("amy-4", 104), REVIEWS);
  const [options] = seen;
  assert.deepEqual(options.scopes, [{ c: "amy-4" }]);
  assert.deepEqual(options.pageTags, ["catalog:c:amy-4"]);
  assert.equal(options.storeWhen({ productReviews: REVIEWS }), "store");
  assert.deepEqual(options.variables, { odId: 104, start: 0, limit: 5 });
});

test("reviews ride along with the product entry", () => {
  const { withReviews } = createLoader({})(
    join(src, "utils/catalog/reviews.ts")
  );
  const entry = {
    id: "7",
    attributes: { name: "Amy", descriptionHtml: "<p>Amy</p>", odId: 101 }
  };
  const withList = withReviews(entry, REVIEWS);
  assert.equal(withList.attributes.reviews, REVIEWS);
  assert.equal(withList.id, "7");
  assert.deepEqual(
    { ...withList.attributes, reviews: undefined },
    { ...entry.attributes, reviews: undefined }
  );
  assert.equal(entry.attributes.reviews, undefined);
  assert.equal(withReviews(entry, null).attributes.reviews, null);
  assert.equal(withReviews(undefined, REVIEWS), undefined);
});

test("card and list helpers load without the server catalog reader", () => {
  const reviews = createLoader({
    get "@/lib/server"() {
      throw new Error("the shared module imports the server reader");
    }
  })(join(src, "utils/catalog/reviews.ts"));
  assert.equal(reviews.REVIEWS_PAGE_SIZE, 5);
  assert.equal(typeof reviews.cardRating, "function");
  assert.equal(typeof reviews.withReviews, "function");
  assert.equal(reviews.loadProductReviews, undefined);
});

test("the server reviews module exports only its readers", () => {
  const server = createLoader({})(join(src, "lib/reviews.ts"));
  assert.deepEqual(Object.keys(server).sort(), [
    "loadPageReviews",
    "loadProductReviews"
  ]);
});
