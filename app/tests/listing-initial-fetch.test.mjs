import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const loadCacheHook = ({ cached = null } = {}) => {
  const calls = [];
  const listeners = new Map();
  const { useProductListCache } = createLoader({
    react: {
      useCallback: (fn) => fn,
      useRef: (current) => ({ current }),
      useEffect: (fn) => fn()
    },
    "@/utils/helpers": {
      saveProductListCache: () => {},
      getProductListCache: () => cached,
      clearProductListCache: () => {},
      consumeScrollTarget: () => null
    },
    "@/utils/navigation": { usePathname: () => "/uk/hookah" }
  })(resolve(src, "hooks/useProductListCache.ts"));
  return {
    calls,
    listeners,
    run: (search, hasInitialList = false) => {
      globalThis.window = {
        location: { search, pathname: "/uk/hookah" },
        scrollTo: () => {},
        addEventListener: (type, listener) => listeners.set(type, listener),
        removeEventListener: () => {}
      };
      useProductListCache({
        setProducts: () => {},
        setPaginationMeta: () => {},
        fetchFilterProduct: async (...args) => {
          calls.push(args);
        },
        initialVariables: { numberOf: { gt: 0 } },
        hasInitialList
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
