import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

globalThis.AsyncLocalStorage ??= AsyncLocalStorage;
const { staticGenerationAsyncStorage } = appRequire(
  "next/dist/client/components/static-generation-async-storage.external"
);

let sitemapInvalidations = 0;
const { refreshCatalog, invalidateCatalogAfterOrder, CATALOG_CACHE_TAG } =
  createLoader({
    "./sitemapSnapshot": {
      invalidateSitemap: async () => {
        sitemapInvalidations++;
      }
    }
  })(join(src, "lib/catalogCache.ts"));

const originalFetch = globalThis.fetch;
const originalConsoleError = console.error;
afterEach(() => {
  globalThis.fetch = originalFetch;
  console.error = originalConsoleError;
  sitemapInvalidations = 0;
});

const inRouteHandler = async (revalidateTag, callback) => {
  const fetch = async () => new Response("{}");
  fetch.__nextGetStaticStore = () => staticGenerationAsyncStorage;
  globalThis.fetch = fetch;
  const tags = [];
  const store = {
    urlPathname: "/api/test",
    isStaticGeneration: false,
    incrementalCache: {
      revalidateTag: (tag) => {
        tags.push(tag);
        return revalidateTag(tag);
      }
    }
  };
  await staticGenerationAsyncStorage.run(store, async () => callback());
  const startedAt = Date.now();
  let timer;
  await Promise.race([
    Promise.all(Object.values(store.pendingRevalidates ?? {})),
    new Promise((resolve) => {
      timer = setTimeout(resolve, 3000);
    })
  ]);
  clearTimeout(timer);
  return { tags, waitedMs: Date.now() - startedAt };
};

test("the refresh drops the catalog tag and every cached page", async () => {
  const { tags } = await inRouteHandler(async () => {}, refreshCatalog);
  assert.equal(sitemapInvalidations, 1);
  assert.equal(CATALOG_CACHE_TAG, "strapi-catalog");
  assert.deepEqual(tags, ["strapi-catalog", "_N_T_/layout"]);
});

test("an order drops only the catalog tag", async () => {
  const { tags } = await inRouteHandler(
    async () => {},
    invalidateCatalogAfterOrder
  );
  assert.equal(sitemapInvalidations, 1);
  assert.deepEqual(tags, ["strapi-catalog"]);
});

test("an order response waits at most a second for a hanging cache", async () => {
  const { tags, waitedMs } = await inRouteHandler(
    () => new Promise(() => {}),
    invalidateCatalogAfterOrder
  );
  assert.deepEqual(tags, ["strapi-catalog"]);
  assert.ok(waitedMs >= 900 && waitedMs < 2000, `waited ${waitedMs}ms`);
});

test("an order outside a Next request logs instead of throwing", () => {
  const logged = [];
  console.error = (...args) => logged.push(args);
  assert.doesNotThrow(invalidateCatalogAfterOrder);
  assert.equal(logged.length, 1);
});
