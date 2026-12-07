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
    },
    invalidate: (tag) => {
      for (const [key, entry] of entries) {
        if (entry.ctx.tags.includes(tag)) entries.delete(key);
      }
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

test("cachedQuery passes its abort signal to the catalog fetch", async () => {
  const { cachedQuery, calls, render } = setUp();
  const controller = new AbortController();
  await render(() =>
    cachedQuery({
      query: QUERY,
      variables: { slug: "signal" },
      signal: controller.signal
    })
  );
  assert.equal(calls.length, 1);
  assert.ok(calls[0].init.signal);
  assert.equal(calls[0].init.signal.aborted, false);
  controller.abort();
  assert.equal(calls[0].init.signal.aborted, true);
});

test("catalog data is cached without a time limit per query and variables", async () => {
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

  const [[key, { ctx }]] = [...incrementalCache.entries];
  assert.equal(ctx.revalidate, false);
  assert.deepEqual(ctx.tags, ["strapi-catalog"]);
  assert.match(key, /catalog-v\d+/);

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
  accessory: "app/[locale]/accessory/[type]/[brand]/[accessoryId]/page.tsx",
  bong: "app/[locale]/bong/[type]/[brand]/[bongId]/page.tsx"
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
    "@/componets/molecules": { Head: () => null, Breadcrumb: () => null },
    "@/utils/helpers": {
      getLocale: ({ locale }) => locale,
      isInStock: () => true,
      checkImageFormat: () => "image/png"
    },
    "next-intl/server": {
      getTranslations: async ({ locale, namespace }) =>
        Object.assign((key) => key, {
          raw: (key) =>
            JSON.parse(
              readFileSync(join(src, "../messages", `${locale}.json`), "utf8")
            )[namespace][key]
        }),
      unstable_setRequestLocale: () => {}
    }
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

test("a missing product is cached as not found until the catalog is refreshed", async () => {
  const { renders, answerWith, calls, incrementalCache } =
    setUpProductPage("tobacco");
  answerWith(() => NO_PRODUCTS);
  for (const render of [...renders("ru"), ...renders("ru")]) {
    await assert.rejects(render, isNotFound);
  }
  assert.equal(calls.length, 1);

  answerWith(() =>
    calls.at(-1).body.operationName === WEIGHT_VARIANTS
      ? WEIGHT_GROUP
      : productAnswer("tobacco")
  );
  for (const render of renders("ru")) await assert.rejects(render, isNotFound);
  incrementalCache.invalidate("strapi-catalog");
  for (const render of renders("ru")) await render();
});

test("a product page fails without caching anything while Strapi is down", async () => {
  for (const category of ["coal", "bong"]) {
    const { renders, answerWith, incrementalCache } =
      setUpProductPage(category);
    for (const failure of [
      () => GRAPHQL_ERROR,
      () => new TypeError("fetch failed")
    ]) {
      answerWith(failure);
      for (const render of renders("uk")) {
        await assert.rejects(render, (error) => !isNotFound(error));
      }
    }
    assert.equal(incrementalCache.entries.size, 0, category);
    answerWith(() => productAnswer(category));
    for (const render of renders("uk")) await render();
  }
});

test("a stale product entry is still served while Strapi fails", async () => {
  console.error = () => {};
  const { renders, answerWith, incrementalCache } = setUpProductPage("hookah");
  answerWith(() => productAnswer("hookah"));
  for (const render of renders("uk")) await render();
  incrementalCache.markStale();
  answerWith(() => new TypeError("fetch failed"));
  for (const render of renders("uk")) await render();
});

const WEIGHT_VARIANTS = "GetTobaccoBrandVariants";
const UNKNOWN_WEIGHT_FIELD = {
  data: null,
  errors: [
    {
      message: 'Cannot query field "weight" on type "ComponentProductsTobacco".'
    }
  ]
};
const weightVariant = (compositeId, size) => ({
  attributes: {
    compositeId,
    numberOf: 3,
    category: relation({ name: "tobacco" }),
    brand: relation({ slug: "brand" }),
    product: [
      { weight: relation({ size }), tobacco: { data: { documentId: "mango" } } }
    ]
  }
});
const WEIGHT_GROUP = {
  data: {
    products: {
      data: [weightVariant("1-product", 100), weightVariant("2-product", 50)],
      meta: { pagination: { pageCount: 1, total: 2 } }
    }
  }
};
const renderTobacco = async (render) => {
  const [, page] = render;
  const element = await page();
  const [head, , product] = element.props.children;
  return { jsonLd: head.props.structuredData, page: product.props };
};

test("a rejected weight variant query leaves the tobacco page as it was", async () => {
  console.error = () => {};
  const { renders, answerWith, calls, incrementalCache } =
    setUpProductPage("tobacco");
  answerWith(() =>
    calls.at(-1).body.operationName === WEIGHT_VARIANTS
      ? UNKNOWN_WEIGHT_FIELD
      : productAnswer("tobacco")
  );
  const after = await renderTobacco(renders("uk"));
  assert.equal("weight" in after.jsonLd, false);
  assert.equal(after.page.data.attributes.compositeId, "1-product");
  assert.deepEqual(after.page.weightOptions, []);
  assert.equal(incrementalCache.entries.size, 1);
  assert.ok(
    calls.some(({ body }) => body.operationName === WEIGHT_VARIANTS),
    "the variant query was never sent"
  );

  answerWith(() =>
    calls.at(-1).body.operationName === WEIGHT_VARIANTS
      ? WEIGHT_GROUP
      : productAnswer("tobacco")
  );
  const recovered = await renderTobacco(renders("uk"));
  assert.deepEqual(
    recovered.page.weightOptions.map(({ size, isCurrent }) => [
      size,
      isCurrent
    ]),
    [
      [50, false],
      [100, true]
    ]
  );
  assert.deepEqual(recovered.jsonLd.weight, {
    "@type": "QuantitativeValue",
    value: 100,
    unitCode: "GRM"
  });
  assert.equal(incrementalCache.entries.size, 2);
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

test("home, catalog, brand and product pages read Strapi through the data cache", () => {
  const catalogPages = localePages.filter((page) =>
    /^app\/\[locale\]\/(tobacco|hookah|coal|accessory|bong)\//.test(page)
  );
  assert.equal(catalogPages.length, 32);
  const subtypeModules = [
    "app/[locale]/accessory/[type]/_subtype/listing.tsx",
    "app/[locale]/accessory/[type]/_subtype/brandListing.tsx",
    "lib/subtypes.ts"
  ];
  const landingModules = ["app/[locale]/bong/[type]/_landing/listing.tsx"];
  for (const page of [...catalogPages, "app/[locale]/page.tsx"]) {
    const source = [
      page,
      ...(read(page).includes("/_subtype/") ? subtypeModules : []),
      ...(read(page).includes("/_landing/") ? landingModules : [])
    ]
      .map(read)
      .join("\n");
    assert.doesNotMatch(source, /\b(getQuery|getClient)\b/, page);
    if (/^app\/\[locale\]\/(coal|accessory)\/page\.tsx$/.test(page)) {
      assert.match(source, /\bgetPopulatedCategoryTypes\(/, page);
      const types = read("lib/categoryTypes.ts");
      assert.doesNotMatch(types, /\b(getQuery|getClient|fetchCatalogData)\b/);
      assert.match(types, /\bgetCachedQuery\(/);
    } else if (page === "app/[locale]/bong/page.tsx") {
      assert.match(source, /\bbongTotalsOrEmpty\(/, page);
      const totals = read("lib/bongTotals.ts");
      assert.doesNotMatch(totals, /\b(getQuery|getClient|fetchCatalogData)\b/);
      assert.match(totals, /\bcachedQuery\(/);
    } else {
      assert.match(source, /\b(getCachedQuery|cachedQuery)\(/, page);
    }
  }

  const productList = read("lib/productList.ts");
  assert.doesNotMatch(productList, /\bgetClient\b/);
  assert.match(productList, /\bcachedQuery\(/);
});

const sourceFiles = walk(src)
  .filter((path) => /\.(ts|tsx)$/.test(path))
  .map(rel);

test("equal catalog data shares one key in every route and different data never does", async () => {
  setUp();
  const keys = [];
  const server = createLoader({
    "@/utils/helpers": { getLocale: ({ locale }) => locale ?? "uk" },
    "next/cache": {
      unstable_cache: (cb, keyParts) => {
        assert.equal(keyParts.length, 1);
        keys.push(`${cb.toString()}-${keyParts.join(",")}`);
        return cb;
      }
    }
  })(join(src, "lib/server.tsx"));
  const query = (variables) => server.cachedQuery({ query: QUERY, variables });
  await query({ locale: "uk", slug: "molfar" });
  await query({ locale: "uk", slug: "molfar" });
  await query({ locale: "ru", slug: "molfar" });
  await query({ locale: "uk", slug: "darkside" });
  await server.cachedQuery({ query: OTHER_QUERY, variables: { locale: "uk" } });
  await query({ locale: "uk" });
  await server.cachedCatalog(["a,b"], async () => 1);
  await server.cachedCatalog(["a", "b"], async () => 2);
  await server.cachedCatalog(["list"], async () => 3);
  await server.cachedCatalog(["list"], async () => 4);

  assert.ok(keys.every((key) => key.startsWith("strapi-catalog-")));
  assert.equal(keys[0], keys[1]);
  assert.equal(keys[8], keys[9]);
  const distinct = [0, 2, 3, 4, 5, 6, 7, 8].map((i) => keys[i]);
  assert.equal(new Set(distinct).size, distinct.length);
});

test("no Strapi data is cached with a time limit", () => {
  const cacheUsers = sourceFiles.filter((file) =>
    /\bunstable_cache\b/.test(read(file))
  );
  assert.deepEqual(cacheUsers, ["lib/server.tsx"]);
  const server = read("lib/server.tsx");
  assert.equal(server.match(/\bunstable_cache\(/g).length, 1);
  assert.equal(server.match(/\bCACHE_OPTIONS\b/g).length, 2);
  assert.match(
    server,
    /const CACHE_OPTIONS = \{ revalidate: false as const, tags: \[CATALOG_CACHE_TAG\] \};/
  );

  for (const file of sourceFiles) {
    const source = read(file);
    assert.doesNotMatch(source, /\brevalidate\s*:\s*\d/, file);
    assert.doesNotMatch(source, /\bnext\s*:\s*\{[^}]*revalidate/, file);
    assert.doesNotMatch(source, /cache\s*:\s*["']force-cache["']/, file);
    for (const [, value] of source.matchAll(
      /export const revalidate\s*=\s*([^;\n]+)/g
    )) {
      assert.equal(value.trim(), "false", file);
    }
  }
  assert.match(
    read("app/[locale]/page.tsx"),
    /export const revalidate = false;/
  );
  assert.match(
    read("app/sitemap.ts"),
    /export const dynamic = "force-dynamic";/
  );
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
    const guards = read(page).match(
      /if \(!data\.brands\?\.data\?\.length\) notFound\(\);/g
    );
    assert.equal(guards?.length, 2, page);
  }
});

test("preview deployments refresh catalog snapshots without changing production cache keys", async (t) => {
  const previous = Object.fromEntries(
    ["VERCEL_ENV", "VERCEL_DEPLOYMENT_ID"].map((key) => [key, process.env[key]])
  );
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const entries = new Map();
  const deployment = (environment, id) => {
    process.env.VERCEL_ENV = environment;
    process.env.VERCEL_DEPLOYMENT_ID = id;
    return createLoader({
      "next/cache": {
        unstable_cache: (load, keyParts) => async () => {
          const key = JSON.stringify(keyParts);
          if (!entries.has(key)) entries.set(key, await load());
          return entries.get(key);
        }
      },
      "@/utils/helpers": { getLocale: ({ locale }) => locale ?? "uk" }
    })(join(src, "lib/server.tsx"));
  };

  const snapshots = async (server, version) =>
    Promise.all([
      server.cachedCatalog(["products", "translations"], async () => version),
      server.cachedCatalog(["articles", "uk"], async () => version)
    ]);

  const previousPreview = deployment("preview", "dpl_old");
  assert.deepEqual(await snapshots(previousPreview, "old"), ["old", "old"]);
  assert.deepEqual(await snapshots(previousPreview, "changed"), ["old", "old"]);

  const nextPreview = deployment("preview", "dpl_new");
  assert.deepEqual(await snapshots(nextPreview, "fresh"), ["fresh", "fresh"]);
  assert.deepEqual(await snapshots(nextPreview, "changed"), ["fresh", "fresh"]);

  const production = deployment("production", "dpl_production_old");
  assert.deepEqual(await snapshots(production, "live"), ["live", "live"]);
  const nextProduction = deployment("production", "dpl_production_new");
  assert.deepEqual(await snapshots(nextProduction, "changed"), [
    "live",
    "live"
  ]);
});
