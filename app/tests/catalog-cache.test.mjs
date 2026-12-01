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

const PRODUCT_PAGES = {
  tobacco: "app/[locale]/tobacco/[brand]/[tobaccoId]/page.tsx",
  hookah: "app/[locale]/hookah/[brand]/[hookahId]/page.tsx",
  coal: "app/[locale]/coal/[type]/[brand]/[coalId]/page.tsx",
  accessory: "app/[locale]/accessory/[type]/[brand]/[accessoryId]/page.tsx"
};
const relation = (attributes) => ({ data: { attributes } });
const productAnswer = (category) => ({
  data: {
    products: {
      data: [
        {
          id: "1",
          attributes: {
            category: relation({ name: category }),
            type: relation({ slugType: "kokosove" }),
            brand: relation({ name: "Brand", slug: "brand" }),
            compositeId: "1-product",
            name: "Product",
            previewImage: relation({ url: "https://images.example/p.png" })
          }
        }
      ]
    }
  }
});
const NO_PRODUCTS = { data: { products: { data: [] } } };
const isNotFound = (error) => error?.digest === "NEXT_NOT_FOUND";

const setUpProductPage = (category) => {
  const context = setUp();
  const page = createLoader({
    "@/lib/server": context,
    "@/componets/pages": {
      HookahProductPage: () => null,
      AccessoryProductPage: () => null,
      TobaccoProductPage: () => null
    },
    "@/componets/molecules": { Head: () => null },
    "@/utils/helpers": {
      getLocale: ({ locale }) => locale,
      isInStock: () => true
    },
    "next-intl/server": { getTranslations: async () => (key) => key }
  })(join(src, PRODUCT_PAGES[category]));
  const renders = (locale) => {
    const args = {
      params: {
        locale,
        type: "kokosove",
        brand: "brand",
        [`${category}Id`]: "1-product"
      }
    };
    return [page.generateMetadata, page.default].map(
      (render) => () => context.render(() => render(args))
    );
  };
  return { ...context, renders };
};

const later = async (ms, callback) => {
  const now = Date.now;
  Date.now = () => now() + ms;
  try {
    return await callback();
  } finally {
    Date.now = now;
  }
};

for (const category of Object.keys(PRODUCT_PAGES)) {
  test(`${category} page returns 404 once an unpublished product's entry expires`, async () => {
    const { renders, answerWith, incrementalCache } =
      setUpProductPage(category);
    for (const locale of ["uk", "ru"]) {
      answerWith(() => productAnswer(category));
      for (const render of renders(locale)) await render();
      answerWith(() => NO_PRODUCTS);
      for (const render of renders(locale)) await render();

      incrementalCache.markStale();
      await later(301_000, async () => {
        for (const render of renders(locale)) {
          await assert.rejects(render, isNotFound);
        }
      });
    }
  });
}

test("a missing product is cached as not found, never as an error", async () => {
  const { renders, answerWith, calls } = setUpProductPage("tobacco");
  answerWith(() => NO_PRODUCTS);
  for (const render of [...renders("ru"), ...renders("ru")]) {
    await assert.rejects(render, isNotFound);
  }
  assert.equal(calls.length, 1);

  answerWith(() => productAnswer("tobacco"));
  for (const render of renders("ru")) await assert.rejects(render, isNotFound);
  await later(301_000, async () => {
    for (const render of renders("ru")) await render();
  });
});

test("an expired product entry is still served while Strapi fails", async () => {
  console.error = () => {};
  const { renders, answerWith, incrementalCache } = setUpProductPage("hookah");
  answerWith(() => productAnswer("hookah"));
  for (const render of renders("uk")) await render();
  incrementalCache.markStale();
  answerWith(() => new TypeError("fetch failed"));
  await later(301_000, async () => {
    for (const render of renders("uk")) await render();
  });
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
    assert.match(
      source,
      /\b(getCachedQuery|getFreshCachedQuery|cachedQuery)\(/,
      page
    );
  }

  for (const page of Object.values(PRODUCT_PAGES)) {
    assert.doesNotMatch(read(page), /\bgetCachedQuery\b/, page);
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

const BRAND_PAGES = [
  "app/[locale]/tobacco/[brand]/page.tsx",
  "app/[locale]/hookah/[brand]/page.tsx",
  "app/[locale]/coal/[type]/[brand]/page.tsx",
  "app/[locale]/accessory/[type]/[brand]/page.tsx"
];

test("an unknown brand renders a 404 instead of crashing on empty data", () => {
  for (const page of BRAND_PAGES) {
    const guards = read(page).match(/if \(!data\.brands\?\.data\?\.length\) notFound\(\);/g);
    assert.equal(guards?.length, 2, page);
  }
});
