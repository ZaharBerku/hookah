export const STATE_PATH = "/api/storefront/catalog-state";
export const PUBLICATIONS_PATH = "/api/storefront/catalog-publications";

const urlOf = (input) => String(input instanceof Request ? input.url : input);
const realNow = Date.now.bind(Date);
const headerOf = (init, name) => new Headers(init?.headers).get(name);

const numberOf = (value) => {
  const digits = /^(\d{1,10})(?:-|$)/.exec(String(value ?? ""))?.[1];
  return digits && Number(digits) > 0 ? Number(digits) : undefined;
};

/** The exact scopes the CMS records for a change: each composite ID and each product number. */
export const scopeKeys = (products = []) => {
  const keys = new Set();
  for (const { odId, compositeId } of products) {
    for (const number of [numberOf(odId), numberOf(compositeId)]) {
      if (number !== undefined) keys.add(`n:${number}`);
    }
    if (compositeId) keys.add(`c:${compositeId}`);
  }
  return [...keys];
};

export const tagOf = (state) =>
  `"${state.revision}-${Date.parse(state.publishedAt)}"`;

/**
 * An in-memory copy of the CMS publication state with its own clock, shaped like the CMS endpoint's
 * answer. `withdraw` and `republish` record identities (`locale:compositeId`) as the CMS does.
 */
export const createCatalogState = ({ epoch = "test-epoch" } = {}) => {
  let offset = 0;
  const now = () => realNow() + offset;
  const origin = [1, now() - 60_000];
  let state = {
    epoch,
    revision: 1,
    publishedAt: new Date(origin[1]).toISOString(),
    origin,
    all: origin,
    lists: null,
    scopes: {},
    floor: null,
    visibility: {},
    visibilityFloor: 0
  };
  return {
    now,
    advance(ms) {
      offset += ms;
    },
    get: () => structuredClone(state),
    set(next) {
      state = structuredClone(next);
    },
    publish({ all, products, withdraw = [], republish = [] } = {}) {
      const ms = Math.max(now(), Date.parse(state.publishedAt) + 1);
      const entry = [state.revision + 1, ms];
      const next = structuredClone(state);
      next.revision = entry[0];
      next.publishedAt = new Date(ms).toISOString();
      if (all || !products) {
        Object.assign(next, {
          all: entry,
          lists: entry,
          scopes: {},
          floor: null
        });
      } else {
        next.lists = entry;
        for (const key of scopeKeys(products)) next.scopes[key] = entry;
      }
      for (const id of withdraw) next.visibility[id] = [ms, 0];
      for (const id of republish) next.visibility[id] = [ms, 1];
      state = next;
      return structuredClone(state);
    }
  };
};

/** The CMS state endpoint's answer: conditional on its validator and dated by the CMS clock. */
export const stateResponse = (catalog, init) => {
  const state = catalog.get();
  const headers = {
    date: new Date(catalog.now()).toUTCString(),
    etag: tagOf(state)
  };
  return headerOf(init, "if-none-match") === headers.etag
    ? new Response(null, { status: 304, headers })
    : Response.json(state, { headers });
};

/** Wraps a fetch stub so the publication state endpoints answer from `catalog`. */
export const withCatalogState =
  (catalog, fetchStub, { publications = [] } = {}) =>
  async (input, init) => {
    const url = urlOf(input);
    if (new URL(url).pathname === STATE_PATH)
      return stateResponse(catalog, init);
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
    generateCacheKey: async (key) => key,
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
