import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const rowsFor = (name, count) =>
  Array.from({ length: count }, (_, index) => ({
    attributes: { compositeId: `${index + 1}-${name}` }
  }));

const setUp = ({ total = 25, pageSize = 2, answer } = {}) => {
  const calls = [];
  const inFlight = { now: 0, max: 0 };
  const cached = [];
  const { loadCatalogProducts } = createLoader({
    "@/lib/server": {
      cachedCatalog: async (key, load) => {
        const value = await load();
        cached.push(value);
        return value;
      },
      fetchCatalogData: async (query, variables) => {
        const name = query.definitions[0].name.value;
        calls.push([name, variables.page]);
        inFlight.now += 1;
        inFlight.max = Math.max(inFlight.max, inFlight.now);
        try {
          await new Promise((resolve) => setTimeout(resolve, 5));
          if (answer) return await answer(name, variables.page);
          const rows = rowsFor(name, total);
          const page = variables.page;
          return {
            products: {
              data: rows.slice((page - 1) * pageSize, page * pageSize),
              meta: {
                pagination: { pageCount: Math.ceil(total / pageSize), total }
              }
            }
          };
        } finally {
          inFlight.now -= 1;
        }
      }
    }
  })(join(src, "lib/catalogProducts.ts"));
  return { calls, inFlight, cached, loadCatalogProducts };
};

test("the product list reads every page with at most four requests per locale at a time", async () => {
  const { calls, inFlight, loadCatalogProducts } = setUp();
  const { uk, ru } = await loadCatalogProducts();
  assert.equal(uk.length, 25);
  assert.equal(ru.length, 25);
  assert.equal(
    new Set(uk.map(({ attributes }) => attributes.compositeId)).size,
    25
  );
  assert.equal(calls.length, 26);
  assert.ok(inFlight.max <= 8, `max in flight ${inFlight.max}`);
  assert.ok(inFlight.max > 2);
});

test("pages that disagree on the size of the list fail without caching anything", async () => {
  for (const changed of [
    { pageCount: 13, total: 26 },
    { pageCount: 13, total: 24 },
    { pageCount: 12, total: 23 }
  ]) {
    const { cached, loadCatalogProducts } = setUp({
      answer: (name, page) => ({
        products: {
          data: rowsFor(name, 2),
          meta: {
            pagination:
              name === "GetSitemapProducts" && page === 7
                ? changed
                : { pageCount: 13, total: 25 }
          }
        }
      })
    });
    await assert.rejects(
      loadCatalogProducts(),
      /changed while it was being read/
    );
    assert.equal(cached.length, 0);
  }
});

test("a stalled Strapi request fails the list after ten seconds", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { cached, loadCatalogProducts } = setUp({
    answer: () => new Promise(() => {})
  });
  const loading = loadCatalogProducts();
  const failure = assert.rejects(loading, /did not answer list page 1/);
  t.mock.timers.tick(5);
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(9_994);
  await new Promise((resolve) => setImmediate(resolve));
  let settled = false;
  loading
    .catch(() => {})
    .finally(() => {
      settled = true;
    });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false);
  t.mock.timers.tick(1);
  await failure;
  assert.equal(cached.length, 0);
});

test("an optional brand relation query failure falls back without caching degraded data", async () => {
  let unavailable = true;
  const { calls, cached, loadCatalogProducts } = setUp({
    total: 1,
    answer: (name) => {
      if (unavailable && name === "GetSitemapProducts") {
        throw new Error("Brand types query failed");
      }
      return {
        products: {
          data: rowsFor(name, 1),
          meta: { pagination: { pageCount: 1, total: 1 } }
        }
      };
    }
  });
  const degraded = await loadCatalogProducts();
  assert.equal(
    degraded.uk[0].attributes.compositeId,
    "1-GetSitemapProductsFallback"
  );
  assert.equal(
    degraded.ru[0].attributes.compositeId,
    "1-GetSitemapTranslations"
  );
  assert.equal(cached.length, 0);
  assert.ok(calls.some(([name]) => name === "GetSitemapProductsFallback"));

  unavailable = false;
  const recovered = await loadCatalogProducts();
  assert.equal(recovered.uk[0].attributes.compositeId, "1-GetSitemapProducts");
  assert.equal(cached.length, 1);
});
