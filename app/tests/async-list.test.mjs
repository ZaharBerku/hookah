import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const createHookRunner = () => {
  const slots = [];
  const cleanups = [];
  let cursor = 0;
  const slot = (init) => {
    const index = cursor++;
    if (!(index in slots)) slots[index] = init();
    return slots[index];
  };
  const memo = (factory, deps) => {
    const entry = slot(() => ({ deps: null, value: undefined }));
    const changed =
      !entry.deps || deps.some((dep, index) => dep !== entry.deps[index]);
    if (changed) {
      entry.deps = deps;
      entry.value = factory();
    }
    return entry.value;
  };
  const react = {
    useState: (initial) => {
      const entry = slot(() => {
        const state = { value: initial };
        state.set = (next) => {
          state.value = next;
        };
        return state;
      });
      return [entry.value, entry.set];
    },
    useMemo: memo,
    useCallback: (fn, deps) => memo(() => fn, deps),
    useEffect: (effect, deps) => {
      const entry = slot(() => ({ deps: null }));
      if (entry.deps && deps.every((dep, index) => dep === entry.deps[index])) {
        return;
      }
      entry.deps = deps;
      const cleanup = effect();
      if (cleanup) cleanups.push(cleanup);
    }
  };
  const { useAsyncList } = createLoader({ react })(
    resolve(src, "hooks/useAsyncList.tsx")
  );
  return {
    render: (options) => {
      cursor = 0;
      return useAsyncList(options);
    },
    unmount: () => cleanups.splice(0).forEach((cleanup) => cleanup())
  };
};

test("fetch through a new result object on every render is debounced to the last query", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const queries = [];
  const options = {
    initialQuery: { locale: "uk" },
    asyncFunction: async (query) => {
      queries.push(query);
      return [query.name];
    }
  };
  const { render } = createHookRunner();
  for (const name of ["a", "ab", "abc"]) {
    const list = render(options);
    assert.doesNotThrow(() => list.fetch({ name }));
    t.mock.timers.tick(100);
  }
  assert.deepEqual(queries, []);
  t.mock.timers.tick(599);
  assert.deepEqual(queries, []);
  t.mock.timers.tick(1);
  assert.deepEqual(queries, [{ locale: "uk", name: "abc" }]);
  await Promise.resolve();
  assert.deepEqual(render(options).data, ["abc"]);
});

test("the fetch function stays the same between renders", () => {
  const { render } = createHookRunner();
  const options = { asyncFunction: async () => [] };
  assert.equal(render(options).fetch, render(options).fetch);
});

test("a pending fetch is dropped when the component unmounts", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const queries = [];
  const { render, unmount } = createHookRunner();
  render({
    asyncFunction: async (query) => {
      queries.push(query);
      return [];
    }
  }).fetch({ name: "a" });
  unmount();
  t.mock.timers.tick(1000);
  assert.deepEqual(queries, []);
});
