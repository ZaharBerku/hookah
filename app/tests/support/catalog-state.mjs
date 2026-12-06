export const STATE_PATH = "/api/storefront/catalog-state";
export const PUBLICATIONS_PATH = "/api/storefront/catalog-publications";

const urlOf = (input) => String(input instanceof Request ? input.url : input);

/** An in-memory copy of the CMS publication state, shaped like the CMS endpoint's answer. */
export const createCatalogState = ({
  epoch = "test-epoch",
  buckets = 64
} = {}) => {
  const origin = [1, "t1"];
  let state = {
    epoch,
    revision: 1,
    publishedAt: "2026-12-06T10:00:00.000Z",
    buckets,
    origin,
    all: [origin],
    lists: [],
    products: {}
  };
  const numbers = (products) =>
    new Set(
      products.flatMap(({ odId, compositeId }) => [
        ...(Number.isInteger(odId) ? [odId] : []),
        ...(/^(\d+)(?:-|$)/.test(compositeId ?? "")
          ? [Number(/^(\d+)/.exec(compositeId)[1])]
          : [])
      ])
    );
  return {
    get: () => structuredClone(state),
    set(next) {
      state = structuredClone(next);
    },
    publish({ all, products } = {}) {
      const revision = state.revision + 1;
      const entry = [revision, `t${revision}-${state.epoch}`];
      const push = (history = []) => [entry, ...history].slice(0, 3);
      const next = structuredClone(state);
      next.revision = revision;
      if (all || !products) next.all = push(next.all);
      else {
        next.lists = push(next.lists);
        for (const number of numbers(products)) {
          const bucket = String(number % next.buckets);
          next.products[bucket] = push(next.products[bucket]);
        }
      }
      state = next;
      return structuredClone(state);
    }
  };
};

/** Wraps a fetch stub so the publication state endpoints answer from `catalog`. */
export const withCatalogState =
  (catalog, fetchStub, { publications = [] } = {}) =>
  async (input, init) => {
    const url = urlOf(input);
    if (url.endsWith(STATE_PATH)) return Response.json(catalog.get());
    if (url.endsWith(PUBLICATIONS_PATH)) {
      const change = JSON.parse(init?.body ?? "{}");
      publications.push(change);
      const scope =
        change.all || !Array.isArray(change.products)
          ? { all: true }
          : { products: change.products };
      return Response.json({ scope, state: catalog.publish(scope) });
    }
    return fetchStub(input, init);
  };

/** A fake Next incremental cache with the shape the catalog reader uses. */
export const createIncrementalCache = () => {
  const entries = new Map();
  return {
    entries,
    isOnDemandRevalidate: false,
    resets: 0,
    fetchCacheKey: async (key) => key,
    get: async (key) => {
      const entry = entries.get(key);
      return entry ? { value: entry.value, isStale: false } : null;
    },
    set: async (key, value, ctx) => {
      entries.set(key, { value, ctx });
    },
    resetRequestCache() {
      this.resets += 1;
    },
    evict(predicate = () => true) {
      for (const key of [...entries.keys()])
        if (predicate(key)) entries.delete(key);
    }
  };
};
