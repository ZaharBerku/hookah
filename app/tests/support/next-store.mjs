import { AsyncLocalStorage } from "node:async_hooks";

import { appRequire } from "./load-tsx.mjs";

globalThis.AsyncLocalStorage ??= AsyncLocalStorage;

export const { workAsyncStorage } = appRequire(
  "next/dist/server/app-render/work-async-storage.external"
);
export const { workUnitAsyncStorage } = appRequire(
  "next/dist/server/app-render/work-unit-async-storage.external"
);

const fallback = appRequire(
  "next/dist/client/components/http-access-fallback/http-access-fallback"
);

/** What `notFound()` throws. */
export const isNotFound = (error) =>
  fallback.isHTTPAccessFallbackError(error) &&
  fallback.getAccessFallbackHTTPStatus(error) === 404;

/**
 * Runs `callback` in a render set up as Next does: `store` is the work store, and with
 * `isStaticGeneration` a `prerender-legacy` work unit holds `revalidate` and `tags`, which stay
 * readable on `store`. Without it the render has no work unit, as outside a static render.
 */
export const runInRender = (store, callback) => {
  const { isStaticGeneration = false, isPrerendering = false } = store;
  store.isBuildTimePrerendering = isPrerendering;
  if (!isStaticGeneration) return workAsyncStorage.run(store, callback);
  const unit = {
    type: "prerender-legacy",
    phase: "render",
    rootParams: {},
    implicitTags: { tags: [], expirationsByCacheKind: new Map() },
    revalidate: store.revalidate,
    expire: store.revalidate,
    stale: store.revalidate,
    tags: store.tags ?? null
  };
  for (const field of ["revalidate", "tags"]) {
    Object.defineProperty(store, field, {
      configurable: true,
      enumerable: true,
      get: () => unit[field] ?? undefined,
      set: (value) => {
        unit[field] = value;
      }
    });
  }
  return workAsyncStorage.run(store, () =>
    workUnitAsyncStorage.run(unit, callback)
  );
};
