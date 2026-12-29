export const createHookRunner = () => {
  const slots = [];
  let cursor = 0;
  const slot = (init) => {
    const index = cursor++;
    if (!(index in slots)) slots[index] = init();
    return slots[index];
  };
  const same = (left, right) =>
    Boolean(left && right) &&
    left.length === right.length &&
    left.every((dep, index) => Object.is(dep, right[index]));
  const memo = (factory, deps) => {
    const entry = slot(() => ({ deps: null, value: undefined }));
    if (!same(entry.deps, deps)) {
      entry.deps = deps;
      entry.value = factory();
    }
    return entry.value;
  };
  const effects = [];
  const react = {
    useState: (initial) => {
      const entry = slot(() => {
        const state = {
          value: typeof initial === "function" ? initial() : initial
        };
        state.set = (next) => {
          state.value = typeof next === "function" ? next(state.value) : next;
        };
        return state;
      });
      return [entry.value, entry.set];
    },
    useRef: (initial) => slot(() => ({ current: initial })),
    useId: () => slot(() => `id${cursor}`),
    useMemo: memo,
    useCallback: (fn, deps) => memo(() => fn, deps),
    useEffect: (effect, deps) => {
      const entry = slot(() => {
        const created = { deps: null, cleanup: undefined };
        effects.push(created);
        return created;
      });
      if (deps && same(entry.deps, deps)) return;
      entry.cleanup?.();
      entry.deps = deps ?? null;
      entry.cleanup = effect() || undefined;
    }
  };
  return {
    react,
    render: (component) => {
      cursor = 0;
      return component();
    },
    unmount: () => {
      for (const entry of effects) {
        entry.cleanup?.();
        entry.cleanup = undefined;
      }
    }
  };
};

export const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
};

export const flush = () => new Promise((done) => setImmediate(done));
