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
  const { loadCatalogProducts, loadTobaccoBrandProducts } = createLoader({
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
          if (answer) return await answer(name, variables.page, variables);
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
  return {
    calls,
    inFlight,
    cached,
    loadCatalogProducts,
    loadTobaccoBrandProducts
  };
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

test("brand sizes include the second page of published products in the requested locale", async () => {
  const { loadTobaccoBrandProducts } = setUp({
    answer: (name, page, variables) => {
      assert.equal(name, "GetTobaccoBrandVariants");
      assert.deepEqual(variables, { locale: "ru", brand: "flow", page });
      return {
        products: {
          data: [{ attributes: { compositeId: `flow-${page}` } }],
          meta: { pagination: { pageCount: 2, total: 2 } }
        }
      };
    }
  });
  const rows = await loadTobaccoBrandProducts("ru", "flow");
  assert.deepEqual(
    rows.map((row) => row.attributes.compositeId),
    ["flow-1", "flow-2"]
  );
});

test("an incomplete brand response cannot mark a size unavailable", async () => {
  const { loadTobaccoBrandProducts, cached } = setUp({
    answer: () => ({
      products: { data: [], meta: { pagination: { total: 1, pageCount: 1 } } }
    })
  });
  await assert.rejects(loadTobaccoBrandProducts("uk", "flow"), /incomplete/);
  assert.equal(cached.length, 0);
});
