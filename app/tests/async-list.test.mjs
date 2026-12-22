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

const pendingAnswers = () => {
  const answers = [];
  return {
    answers,
    asyncFunction: (query) =>
      new Promise((resolve, reject) => {
        answers.push({ name: query.name, resolve, reject });
      })
  };
};
const settle = () => new Promise((done) => setImmediate(done));

test("a list is pending from the request until its answer, not only while it loads", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const { answers, asyncFunction } = pendingAnswers();
  const options = { asyncFunction };
  const { render } = createHookRunner();
  assert.equal(render(options).isPending, false);

  render(options).fetch({ name: "a" });
  assert.equal(render(options).isPending, true);
  assert.equal(render(options).isLoading, false);

  t.mock.timers.tick(700);
  assert.equal(render(options).isLoading, true);
  answers[0].resolve(["a"]);
  await settle();
  const list = render(options);
  assert.deepEqual(
    [list.data, list.isPending, list.isLoading],
    [["a"], false, false]
  );
});

test("an answer to an older query never replaces a newer one", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const { answers, asyncFunction } = pendingAnswers();
  const options = { asyncFunction };
  const { render } = createHookRunner();

  render(options).fetch({ name: "a" });
  t.mock.timers.tick(700);
  render(options).fetch({ name: "ab" });
  t.mock.timers.tick(700);
  assert.deepEqual(
    answers.map((answer) => answer.name),
    ["a", "ab"]
  );

  answers[1].resolve(["ab"]);
  await settle();
  answers[0].resolve(["a"]);
  await settle();
  const list = render(options);
  assert.deepEqual(
    [list.data, list.isPending, list.isLoading],
    [["ab"], false, false]
  );
});

test("an older answer that arrives first leaves the list pending for the newer one", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const { answers, asyncFunction } = pendingAnswers();
  const options = { asyncFunction };
  const { render } = createHookRunner();

  render(options).fetch({ name: "a" });
  t.mock.timers.tick(700);
  render(options).fetch({ name: "ab" });
  answers[0].reject(new Error("offline"));
  await settle();
  const list = render(options);
  assert.deepEqual([list.data, list.isPending, list.error], [[], true, null]);
});

test("cancelling ends the pending state and mutes the answer on its way", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const { answers, asyncFunction } = pendingAnswers();
  const options = { asyncFunction };
  const { render } = createHookRunner();

  render(options).fetch({ name: "a" });
  t.mock.timers.tick(700);
  render(options).cancel();
  assert.deepEqual(
    [render(options).isPending, render(options).isLoading],
    [false, false]
  );
  answers[0].resolve(["a"]);
  await settle();
  assert.deepEqual(render(options).data, []);
});
