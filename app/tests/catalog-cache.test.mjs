import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

globalThis.AsyncLocalStorage ??= AsyncLocalStorage;
const { staticGenerationAsyncStorage } = appRequire(
  "next/dist/client/components/static-generation-async-storage.external"
);
const { gql } = appRequire("@apollo/client");

const QUERY = gql`
  query Brands($locale: I18NLocaleCode, $slug: String) {
    brands(locale: $locale, slug: $slug) {
      name
    }
  }
`;
const OTHER_QUERY = gql`
  query Types($locale: I18NLocaleCode) {
    types(locale: $locale) {
      name
    }
  }
`;
const GOOD = { data: { brands: [{ name: "Molfar" }] } };
const GRAPHQL_ERROR = {
  data: null,
  errors: [{ message: "Internal server error" }]
};

const createIncrementalCache = () => {
  const entries = new Map();
  return {
    entries,
    isOnDemandRevalidate: false,
    fetchCacheKey: async (key) => key,
    get: async (key) => entries.get(key) ?? null,
    set: async (key, value, ctx) => {
      entries.set(key, { value, ctx, isStale: false });
    },
    markStale: () => {
      for (const entry of entries.values()) entry.isStale = true;
    }
  };
};

const setUp = () => {
  const incrementalCache = createIncrementalCache();
  const calls = [];
  let answer = () => GOOD;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const next = answer();
    if (next instanceof Error) throw next;
    return new Response(JSON.stringify(next), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };
  const server = createLoader({
    "@apollo/experimental-nextjs-app-support/rsc": {
      registerApolloClient: (makeClient) => ({ getClient: makeClient })
    },
    "@/utils/helpers": { getLocale: ({ locale }) => locale ?? "uk" }
  })(join(src, "lib/server.tsx"));
  const store = {
    incrementalCache,
    urlPathname: "/uk/tobacco",
    isStaticGeneration: false,
    nextFetchId: 1
  };
  const render = (callback) =>
    staticGenerationAsyncStorage.run({ ...store }, async () => {
      const renderStore = staticGenerationAsyncStorage.getStore();
      const result = await callback();
      await Promise.allSettled(
        Object.values(renderStore.pendingRevalidates ?? {})
      );
      return result;
    });
  return {
    ...server,
    calls,
    incrementalCache,
    render,
    answerWith: (next) => {
      answer = next;
    }
  };
};

const originalFetch = globalThis.fetch;
const originalConsoleError = console.error;
test.afterEach(() => {
  globalThis.fetch = originalFetch;
  console.error = originalConsoleError;
});

test("catalog data is cached for five minutes per query and variables", async () => {
  const { getCachedQuery, calls, incrementalCache, render } = setUp();
  const brands = () =>
    getCachedQuery({
      params: { locale: "uk" },
      query: QUERY,
      variables: { slug: "molfar" }
    });

  const first = await render(brands);
  const second = await render(brands);
  assert.deepEqual(first.data, GOOD.data);
  assert.deepEqual(second.data, GOOD.data);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body.variables, { locale: "uk", slug: "molfar" });
  assert.equal(calls[0].init.cache, "no-store");

  const [{ ctx }] = [...incrementalCache.entries.values()];
  assert.equal(ctx.revalidate, 300);
  assert.deepEqual(ctx.tags, ["strapi-catalog"]);

  await render(() =>
    getCachedQuery({
      params: { locale: "ru" },
      query: QUERY,
      variables: { slug: "molfar" }
    })
  );
  await render(() =>
    getCachedQuery({ params: { locale: "uk" }, query: OTHER_QUERY })
  );
  assert.equal(calls.length, 3);
  assert.equal(incrementalCache.entries.size, 3);
});

test("a GraphQL error or a network failure is thrown and never cached", async () => {
  const { cachedQuery, calls, incrementalCache, render, answerWith } = setUp();
  const brands = () => render(() => cachedQuery({ query: QUERY }));

  answerWith(() => GRAPHQL_ERROR);
  await assert.rejects(brands);
  answerWith(() => ({ data: null }));
  await assert.rejects(brands);
  answerWith(() => new TypeError("fetch failed"));
  await assert.rejects(brands);
  assert.equal(incrementalCache.entries.size, 0);

  answerWith(() => GOOD);
  assert.deepEqual((await brands()).data, GOOD.data);
  assert.equal(incrementalCache.entries.size, 1);
  assert.equal(calls.length, 4);
});

test("a stale entry keeps being served while Strapi fails", async () => {
  console.error = () => {};
  const { cachedQuery, calls, incrementalCache, render, answerWith } = setUp();
  const brands = () => render(() => cachedQuery({ query: QUERY }));

  await brands();
  incrementalCache.markStale();
  answerWith(() => GRAPHQL_ERROR);
  assert.deepEqual((await brands()).data, GOOD.data);
  answerWith(() => new TypeError("fetch failed"));
  assert.deepEqual((await brands()).data, GOOD.data);
  assert.equal(calls.length, 3);

  const [entry] = incrementalCache.entries.values();
  assert.deepEqual(JSON.parse(entry.value.data.body), GOOD.data);
});

const walk = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
const rel = (path) => relative(src, path).split(sep).join("/");
const read = (file) => readFileSync(join(src, file), "utf8");
const localePages = walk(join(src, "app/[locale]"))
  .filter((path) => path.endsWith(`${sep}page.tsx`))
  .map(rel);
const UNCACHED_PAGES = [
  "app/[locale]/cart/page.tsx",
  "app/[locale]/cart/checkout/page.tsx",
  "app/[locale]/search/page.tsx"
];

test("catalog, brand and product pages read Strapi through the data cache", () => {
  const catalogPages = localePages.filter((page) =>
    /^app\/\[locale\]\/(tobacco|hookah|coal|accessory)\//.test(page)
  );
  assert.equal(catalogPages.length, 14);
  for (const page of catalogPages) {
    const source = read(page);
    assert.doesNotMatch(source, /\b(getQuery|getClient)\b/, page);
    assert.match(source, /\b(getCachedQuery|cachedQuery)\(/, page);
  }

  const productList = read("lib/productList.ts");
  assert.doesNotMatch(productList, /\bgetClient\b/);
  assert.match(productList, /\bcachedQuery\(/);
});

test("cart, checkout, search and the browser GraphQL proxy stay uncached", () => {
  for (const page of UNCACHED_PAGES) {
    const source = read(page);
    assert.match(source, /export const dynamic = "force-dynamic"/, page);
    assert.doesNotMatch(
      source,
      /cachedQuery|getCachedQuery|next\/cache|revalidate/,
      page
    );
  }
  const proxy = read("app/api/graphql/route.ts");
  assert.match(proxy, /cache: "no-store"/);
  assert.doesNotMatch(proxy, /cachedQuery|next\/cache|revalidate/);
});

test("the data cache revalidates on the same five minutes as the home page", () => {
  const stub = new Proxy(() => {}, { get: () => stub, apply: () => stub });
  const server = createLoader({
    "@apollo/experimental-nextjs-app-support/rsc": {
      registerApolloClient: () => ({ getClient: stub })
    }
  })(join(src, "lib/server.tsx"));
  assert.equal(server.CATALOG_REVALIDATE_SECONDS, 300);
  assert.match(read("app/[locale]/page.tsx"), /export const revalidate = 300;/);
});
