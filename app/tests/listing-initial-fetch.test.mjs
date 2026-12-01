import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const loadCacheHook = () => {
  const calls = [];
  const { useProductListCache } = createLoader({
    react: {
      useCallback: (fn) => fn,
      useRef: (current) => ({ current }),
      useEffect: (fn) => fn()
    },
    "@/utils/helpers": {
      saveProductListCache: () => {},
      getProductListCache: () => null,
      clearProductListCache: () => {},
      consumeScrollTarget: () => null
    },
    "@/utils/navigation": { usePathname: () => "/uk/hookah" }
  })(resolve(src, "hooks/useProductListCache.ts"));
  return {
    calls,
    run: (search, hasInitialList = false) => {
      globalThis.window = { location: { search }, scrollTo: () => {} };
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
