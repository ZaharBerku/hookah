import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const loadCacheHook = ({ cached = null } = {}) => {
  const calls = [];
  const restored = [];
  const saved = [];
  const consumed = [];
  const cleared = [];
  const listeners = new Map();
  const { useProductListCache } = createLoader({
    react: {
      useCallback: (fn) => fn,
      useRef: (current) => ({ current }),
      useEffect: (fn) => fn()
    },
    "@/utils/helpers": {
      saveProductListCache: (...args) => saved.push(args),
      getProductListCache: () => cached,
      clearProductListCache: (key) => cleared.push(key),
      consumeScrollTarget: () => {
        consumed.push(true);
        return null;
      }
    },
    "@/utils/navigation": { usePathname: () => "/uk/hookah" }
  })(resolve(src, "hooks/useProductListCache.ts"));
  let hook;
  return {
    calls,
    listeners,
    restored,
    saved,
    consumed,
    cleared,
    updateCache: (...args) => hook.updateCache(...args),
    run: (search, hasInitialList = false, initialCount = 0) => {
      globalThis.window = {
        location: { search, pathname: "/uk/hookah" },
        scrollTo: () => {},
        addEventListener: (type, listener) => listeners.set(type, listener),
        removeEventListener: () => {}
      };
      hook = useProductListCache({
        setProducts: (products) => restored.push(products),
        setPaginationMeta: () => {},
        fetchFilterProduct: async (...args) => {
          calls.push(args);
        },
        initialVariables: { numberOf: { gt: 0 } },
        hasInitialList,
        initialCount
      });
    }
  };
};

test("without a server list the first client fetch loads the URL page", (t) => {
  t.after(() => delete globalThis.window);
  const { calls, run } = loadCacheHook();
  run("?page=3");
  assert.deepEqual(calls, [[{ numberOf: { gt: 0 } }, 3]]);
});

test("the first client fetch loads page 1 for a missing or invalid page", (t) => {
  t.after(() => delete globalThis.window);
  for (const search of ["", "?page=0", "?page=abc", "?brand=x"]) {
    const { calls, run } = loadCacheHook();
    run(search);
    assert.equal(calls[0][1], 1, search);
  }
});

test("a server list means no client fetch at all", (t) => {
  t.after(() => delete globalThis.window);
  const { calls, run } = loadCacheHook();
  run("?page=3", true);
  assert.deepEqual(calls, []);
});

test("going back or forward on the listing refetches the list for that URL", (t) => {
  t.after(() => delete globalThis.window);
  const { calls, listeners, run } = loadCacheHook();
  run("", true);
  globalThis.window.location.search =
    "?sort=cheap&price.between=100,500&page=2";
  listeners.get("popstate")();
  assert.deepEqual(calls, [[{ price: { between: [100, 500] } }, 2]]);
});

test("popstate for another route leaves the list alone", (t) => {
  t.after(() => delete globalThis.window);
  const { calls, listeners, run } = loadCacheHook();
  run("", true);
  globalThis.window.location.pathname = "/uk/tobacco";
  listeners.get("popstate")();
  assert.deepEqual(calls, []);
});

test("back or forward refetches even when the list cache has that URL", (t) => {
  t.after(() => {
    delete globalThis.window;
    delete globalThis.requestAnimationFrame;
    delete globalThis.document;
  });
  globalThis.requestAnimationFrame = () => {};
  const { calls, listeners, run } = loadCacheHook({
    cached: { products: ["stale"], pagination: { page: 1 } }
  });
  run("", true);
  globalThis.window.location.search = "?sort=expensive";
  listeners.get("popstate")();
  assert.deepEqual(calls, [[{}, 1]]);
});

const withCache = (t) =>
  t.after(() => {
    delete globalThis.window;
    delete globalThis.requestAnimationFrame;
    delete globalThis.document;
  });

test("an empty cached list is ignored in favour of the server list", (t) => {
  withCache(t);
  globalThis.requestAnimationFrame = () => {};
  const { restored, calls, run } = loadCacheHook({
    cached: { products: [], pagination: { page: 1 } }
  });
  run("", true, 3);
  assert.deepEqual(restored, []);
  assert.deepEqual(calls, []);
});

test("an empty cached list without a server list still fetches", (t) => {
  withCache(t);
  globalThis.requestAnimationFrame = () => {};
  const { restored, calls, run } = loadCacheHook({
    cached: { products: [], pagination: { page: 1 } }
  });
  run("", false, 0);
  assert.deepEqual(restored, []);
  assert.equal(calls.length, 1);
});

test("a cached list with fewer or equal items than the server list is ignored", (t) => {
  withCache(t);
  globalThis.requestAnimationFrame = (fn) => fn();
  globalThis.document = { querySelector: () => null };
  for (const cachedItems of [["a"], ["a", "b", "c"]]) {
    const { restored, consumed, run } = loadCacheHook({
      cached: { products: cachedItems, pagination: { page: 1 } }
    });
    run("", true, 3);
    assert.deepEqual(restored, [], String(cachedItems.length));
    assert.equal(consumed.length, 1, String(cachedItems.length));
  }
});

test("a cached list that extends the server list is restored", (t) => {
  withCache(t);
  globalThis.requestAnimationFrame = () => {};
  const items = ["a", "b", "c", "d", "e"];
  const { restored, calls, run } = loadCacheHook({
    cached: { products: items, pagination: { page: 2 } }
  });
  run("", true, 3);
  assert.deepEqual(restored, [items]);
  assert.deepEqual(calls, []);
});

test("an empty product list is never written to the cache", (t) => {
  withCache(t);
  globalThis.requestAnimationFrame = () => {};
  const { saved, cleared, run, updateCache } = loadCacheHook();
  run("", true, 3);
  updateCache([], { page: 1 });
  assert.deepEqual(saved, []);
  assert.deepEqual(cleared, ["/uk/hookah"]);
  updateCache(["a"], { page: 1 });
  assert.equal(saved.length, 1);
});
