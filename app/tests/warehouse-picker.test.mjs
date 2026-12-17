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
          state.value = typeof next === "function" ? next(state.value) : next;
        };
        return state;
      });
      return [entry.value, entry.set];
    },
    useRef: (initial) => slot(() => ({ current: initial })),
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
  const { useWarehouses, WAREHOUSE_SEARCH_DELAY } = createLoader({ react })(
    resolve(src, "componets/organisms/ContactForm/useWarehouses.ts")
  );
  return {
    delay: WAREHOUSE_SEARCH_DELAY,
    render: (fetchWarehouses) => {
      cursor = 0;
      return useWarehouses(fetchWarehouses);
    },
    unmount: () => cleanups.splice(0).forEach((cleanup) => cleanup())
  };
};

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
};

const flush = () => new Promise((done) => setImmediate(done));

test("opening the branch list loads at once and shows loading until the branches arrive", async () => {
  const calls = [];
  const response = deferred();
  const fetchWarehouses = (query) => {
    calls.push(query);
    return response.promise;
  };
  const { render } = createHookRunner();
  render(fetchWarehouses).load("city-1");
  assert.deepEqual(calls, [{ settlementRef: "city-1", search: "" }]);
  assert.equal(render(fetchWarehouses).status, "loading");
  response.resolve([{ label: "Branch 1", value: "b1" }]);
  await flush();
  const list = render(fetchWarehouses);
  assert.equal(list.status, "ready");
  assert.deepEqual(list.options, [{ label: "Branch 1", value: "b1" }]);
});

test("typing a branch search shows loading right away and fetches only the last text", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const calls = [];
  const fetchWarehouses = async (query) => {
    calls.push(query.search);
    return [];
  };
  const { render, delay } = createHookRunner();
  render(fetchWarehouses).load("city-1", "1");
  render(fetchWarehouses).load("city-1", "12");
  assert.equal(render(fetchWarehouses).status, "loading");
  t.mock.timers.tick(delay);
  assert.deepEqual(calls, ["12"]);
});

test("a late answer for the previous city does not replace the new city's branches", async () => {
  const answers = { old: deferred(), new: deferred() };
  const fetchWarehouses = ({ settlementRef }) => answers[settlementRef].promise;
  const { render } = createHookRunner();
  render(fetchWarehouses).load("old");
  render(fetchWarehouses).reset();
  render(fetchWarehouses).load("new");
  answers.new.resolve([{ label: "New branch", value: "n" }]);
  await flush();
  answers.old.resolve([{ label: "Old branch", value: "o" }]);
  await flush();
  const list = render(fetchWarehouses);
  assert.equal(list.query.settlementRef, "new");
  assert.deepEqual(list.options, [{ label: "New branch", value: "n" }]);
});

test("a failed request reports an error and retry repeats the same query", async () => {
  const calls = [];
  let fail = true;
  const fetchWarehouses = async (query) => {
    calls.push(query);
    if (fail) throw new Error("network");
    return [{ label: "Branch", value: "b" }];
  };
  const { render } = createHookRunner();
  render(fetchWarehouses).load("city-1");
  await flush();
  assert.equal(render(fetchWarehouses).status, "error");
  fail = false;
  render(fetchWarehouses).retry();
  assert.equal(render(fetchWarehouses).status, "loading");
  await flush();
  assert.equal(render(fetchWarehouses).status, "ready");
  assert.deepEqual(calls, [
    { settlementRef: "city-1", search: "" },
    { settlementRef: "city-1", search: "" }
  ]);
});

test("reset clears the list and drops a pending search", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const calls = [];
  const fetchWarehouses = async (query) => {
    calls.push(query);
    return [];
  };
  const { render, delay } = createHookRunner();
  render(fetchWarehouses).load("city-1", "5");
  render(fetchWarehouses).reset();
  t.mock.timers.tick(delay);
  const list = render(fetchWarehouses);
  assert.deepEqual(calls, []);
  assert.equal(list.status, "idle");
  assert.deepEqual(list.options, []);
  assert.equal(list.query, null);
});
