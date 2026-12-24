import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { test } from "node:test";

import {
  STATE_PATH,
  createCatalogState,
  createIncrementalCache,
  withCatalogState
} from "./support/catalog-state.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";
import {
  isNotFound,
  runInRender,
  workUnitAsyncStorage
} from "./support/next-store.mjs";

globalThis.AsyncLocalStorage ??= AsyncLocalStorage;
const { gql } = appRequire("@apollo/client");
const { print } = appRequire("graphql");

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

const setUp = () => {
  const incrementalCache = createIncrementalCache();
  const catalog = createCatalogState();
  const calls = [];
  let answer = () => GOOD;
  globalThis.fetch = withCatalogState(catalog, async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const next = answer(JSON.parse(init.body));
    if (next instanceof Error) throw next;
    return new Response(JSON.stringify(next), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  });
  const load = createLoader({
    "@/utils/helpers": { getLocale: ({ locale }) => locale ?? "uk" }
  });
  const server = load(join(src, "lib/server.tsx"));
  const state = load(join(src, "lib/catalogState.ts"));
  const render = (callback, { isr = false } = {}) => {
    const store = {
      incrementalCache,
      urlPathname: "/uk/tobacco",
      isStaticGeneration: isr,
      nextFetchId: 1
    };
    return runInRender(store, async () => {
      const result = await callback();
      render.last = store;
      return result;
    });
  };
  return {
    ...server,
    load,
    calls,
    catalog,
    incrementalCache,
    render,
    // A refresh: the CMS records a publication and this worker learns of it.
    publish: (change = { all: true }) => {
      catalog.publish(change);
      state.resetCatalogStateForTests();
    },
    answerWith: (next) => {
      answer = next;
    }
  };
};

const dataKeys = (incrementalCache) =>
  [...incrementalCache.entries.keys()]
    .map((key) => JSON.parse(key))
    .filter((key) => key[0] === "catalog-v4");

// Answers are stored after the caller has its result.
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

const originalFetch = globalThis.fetch;
const originalConsoleError = console.error;
test.afterEach(() => {
  globalThis.fetch = originalFetch;
  console.error = originalConsoleError;
});

test(
  "cachedQuery passes its abort signal to the catalog fetch",
  { timeout: 5000 },
  async () => {
    const { cachedQuery, render } = setUp();
    const answer = globalThis.fetch;
    let started;
    const fetched = new Promise((resolve) => {
      started = resolve;
    });
    globalThis.fetch = (url, init) => {
      if (!init?.body) return answer(url, init);
      started(init.signal);
      return new Promise((_, reject) =>
        init.signal.addEventListener(
          "abort",
          () => reject(init.signal.reason),
          {
            once: true
          }
        )
      );
    };
    const controller = new AbortController();
    const read = render(() =>
      cachedQuery({
        query: QUERY,
        variables: { slug: "signal" },
        signal: controller.signal
      })
    );
    const signal = await fetched;
    assert.equal(signal.aborted, false);
    controller.abort();
    await assert.rejects(read);
    await new Promise((resolve) => {
      if (signal.aborted) resolve();
      else signal.addEventListener("abort", resolve, { once: true });
    });
    assert.equal(signal.aborted, true);
  }
);

test("catalog data is stored once per query and variables, stamped with its publication", async () => {
  const { getCachedQuery, calls, catalog, incrementalCache, render } = setUp();
  const brands = () =>
    getCachedQuery({
      params: { locale: "uk" },
      query: QUERY,
      variables: { slug: "molfar" }
    });

  const first = await render(brands);
  await settle();
  const second = await render(brands);
  assert.deepEqual(first.data, GOOD.data);
  assert.deepEqual(second.data, GOOD.data);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body.variables, { locale: "uk", slug: "molfar" });
  assert.equal(calls[0].init.cache, "no-store");
  const published = Date.parse(catalog.get().publishedAt);
  assert.equal(
    new Headers(calls[0].init.headers).get("x-catalog-revision"),
    `1:${published}`
  );

  const [[key], [{ value, ctx }]] = [
    dataKeys(incrementalCache),
    [...incrementalCache.entries.values()].filter(({ value }) =>
      value.data.body.startsWith('{"v":4')
    )
  ];
  assert.equal(ctx.revalidate, false);
  assert.deepEqual(ctx.tags, []);
  assert.deepEqual(key.slice(-2), [
    print(QUERY),
    JSON.stringify({ locale: "uk", slug: "molfar" })
  ]);
  assert.deepEqual(JSON.parse(value.data.body).publication, [1, published]);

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
  await settle();
  assert.equal(calls.length, 3);
  assert.equal(dataKeys(incrementalCache).length, 3);
});

test("a GraphQL error, a missing collection or a network failure is thrown and never stored", async () => {
  const { cachedQuery, calls, incrementalCache, render, answerWith } = setUp();
  const brands = () => render(() => cachedQuery({ query: QUERY }));

  answerWith(() => GRAPHQL_ERROR);
  await assert.rejects(brands);
  answerWith(() => ({ data: null }));
  await assert.rejects(brands);
  answerWith(() => ({ data: { brands: null } }));
  await assert.rejects(brands);
  answerWith(() => new TypeError("fetch failed"));
  await assert.rejects(brands);
  await settle();
  assert.equal(dataKeys(incrementalCache).length, 0);

  answerWith(() => GOOD);
  assert.deepEqual((await brands()).data, GOOD.data);
  await settle();
  assert.equal(dataKeys(incrementalCache).length, 1);
  assert.equal(calls.length, 5);
});

test("the previous publication's answer keeps being served while Strapi fails", async () => {
  console.error = () => {};
  const { cachedQuery, calls, render, answerWith, publish } = setUp();
  const brands = () => render(() => cachedQuery({ query: QUERY }));

  await brands();
  await settle();
  publish();
  answerWith(() => GRAPHQL_ERROR);
  assert.deepEqual((await brands()).data, GOOD.data);
  answerWith(() => new TypeError("fetch failed"));
  assert.deepEqual((await brands()).data, GOOD.data);
  assert.equal(calls.length, 2);
});

const PRODUCT_PAGES = {
  tobacco: "app/[locale]/tobacco/[brand]/[tobaccoId]/page.tsx",
  hookah: "app/[locale]/hookah/[brand]/[hookahId]/page.tsx",
  coal: "app/[locale]/coal/[type]/[brand]/[coalId]/page.tsx",
  accessory: "app/[locale]/accessory/[type]/[brand]/[accessoryId]/page.tsx",
  bong: "app/[locale]/bong/[type]/[brand]/[bongId]/page.tsx",
  pod: "app/[locale]/pod/[type]/[brand]/[podId]/page.tsx"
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
      getMessages: async ({ locale }) =>
        JSON.parse(
          readFileSync(join(src, "../messages", `${locale}.json`), "utf8")
        ),
      unstable_setRequestLocale: () => {}
    }
  })(join(src, PRODUCT_PAGES[category]));
  const renders = (locale, options) => {
    const args = {
      params: {
        locale,
        type: "kokosove",
        brand: "brand",
        [`${category}Id`]: "1-product"
      }
    };
    return [page.generateMetadata, page.default].map(
      (render) => () => context.render(() => render(args), options)
    );
  };
  return { ...context, renders };
};

test("a product id that never existed stores nothing, while a removed product is stored as missing", async () => {
  const { renders, answerWith, calls, incrementalCache, publish } =
    setUpProductPage("tobacco");
  answerWith(() => NO_PRODUCTS);
  for (const render of [...renders("ru"), ...renders("ru")]) {
    await assert.rejects(render, isNotFound);
  }
  assert.equal(calls.length, 1);
  assert.equal(dataKeys(incrementalCache).length, 0);

  answerWith(() =>
    calls.at(-1).body.operationName === WEIGHT_VARIANTS
      ? WEIGHT_GROUP
      : productAnswer("tobacco")
  );
  publish({ products: [{ odId: 1, compositeId: "1-product" }] });
  for (const render of renders("ru")) await render();
  await settle();
  const stored = dataKeys(incrementalCache).length;
  assert.ok(stored > 0);

  publish({ products: [{ odId: 1, compositeId: "1-product" }] });
  answerWith(() => NO_PRODUCTS);
  for (const render of renders("ru", { isr: true })) {
    await assert.rejects(render, isNotFound);
  }
  await settle();
  assert.equal(dataKeys(incrementalCache).length, stored);
  const missing = calls.length;
  for (const render of renders("ru")) await assert.rejects(render, isNotFound);
  assert.equal(calls.length, missing);
});

test("a product page fails without caching anything while Strapi is down", async () => {
  for (const category of ["coal", "bong", "pod"]) {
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
    assert.equal(dataKeys(incrementalCache).length, 0, category);
    answerWith(() => productAnswer(category));
    for (const render of renders("uk")) await render();
  }
});

test("after a publication the previous product is still served while Strapi fails, for a minute in a cached page", async () => {
  console.error = () => {};
  const { renders, answerWith, render, publish } = setUpProductPage("hookah");
  answerWith(() => productAnswer("hookah"));
  for (const page of renders("uk")) await page();
  await settle();
  publish({ products: [{ odId: 1, compositeId: "1-product" }] });
  answerWith(() => new TypeError("fetch failed"));
  for (const page of renders("uk")) await page();
  for (const page of renders("uk", { isr: true })) {
    await page();
    assert.equal(render.last.revalidate, 60);
    assert.ok(render.last.tags.includes("catalog:c:1-product"));
  }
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
const NO_REVIEWS = {
  data: { productReviews: { total: 0, average: null, reviews: [] } }
};
const storedOperations = (incrementalCache) =>
  dataKeys(incrementalCache)
    .map(
      (key) =>
        key
          .find((part) => typeof part === "string" && /\bquery \w+/.test(part))
          ?.match(/\bquery (\w+)/)[1]
    )
    .sort();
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
  answerWith(() => {
    const { operationName } = calls.at(-1).body;
    if (operationName === WEIGHT_VARIANTS) return UNKNOWN_WEIGHT_FIELD;
    if (operationName === "GetProductReviews") return NO_REVIEWS;
    return productAnswer("tobacco");
  });
  const after = await renderTobacco(renders("uk"));
  await settle();
  assert.equal("weight" in after.jsonLd, false);
  assert.equal(after.page.data.attributes.compositeId, "1-product");
  assert.equal("itemVariant" in after.page.data.attributes, false);
  assert.deepEqual(after.page.weightOptions, []);
  assert.deepEqual(storedOperations(incrementalCache), [
    "GetProductByCompositeId"
  ]);
  assert.ok(
    calls.some(({ body }) => body.operationName === WEIGHT_VARIANTS),
    "the variant query was never sent"
  );

  answerWith(() => {
    const { operationName } = calls.at(-1).body;
    if (operationName === WEIGHT_VARIANTS) return WEIGHT_GROUP;
    if (operationName === "GetProductReviews") return NO_REVIEWS;
    return productAnswer("tobacco");
  });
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
  assert.equal(recovered.page.data.attributes.itemVariant, "100g");
  assert.deepEqual(recovered.jsonLd.weight, {
    "@type": "QuantitativeValue",
    value: 100,
    unitCode: "GRM"
  });
  await settle();
  assert.deepEqual(storedOperations(incrementalCache), [
    "GetProductByCompositeId",
    WEIGHT_VARIANTS
  ]);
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

const reviewedAnswer = (category, ratingCount = 2) => {
  const answer = productAnswer(category);
  Object.assign(answer.data.products.data[0].attributes, {
    odId: 1,
    ratingCount,
    ratingAverage: ratingCount ? "4.5" : null
  });
  return answer;
};
const NO_PARTS = { data: { compatibleParts: [] } };
const SOME_REVIEWS = {
  data: {
    productReviews: {
      total: 2,
      average: 4.5,
      reviews: [
        {
          id: "1",
          rating: 4,
          text: "Тягне добре",
          firstName: "Іван",
          lastName: "Петренко",
          createdAt: "2026-12-17T10:00:00.000Z"
        }
      ]
    }
  }
};

test("a failed reviews read leaves the product page up without reviews, for a minute in a cached page", async () => {
  console.error = () => {};
  const { renders, answerWith, calls, incrementalCache, render } =
    setUpProductPage("hookah");
  let reviewsUp = false;
  answerWith(() => {
    const { operationName } = calls.at(-1).body;
    if (operationName === "GetCompatibleParts") return NO_PARTS;
    if (operationName !== "GetProductReviews") return reviewedAnswer("hookah");
    return reviewsUp ? SOME_REVIEWS : new TypeError("fetch failed");
  });
  const down = await renderTobacco(renders("uk", { isr: true }));
  assert.equal(render.last.revalidate, 60);
  assert.equal(down.page.data.attributes.reviews, null);
  assert.equal("aggregateRating" in down.jsonLd, false);
  assert.equal("review" in down.jsonLd, false);
  await settle();
  assert.equal(
    storedOperations(incrementalCache).includes("GetProductReviews"),
    false
  );

  reviewsUp = true;
  const up = await renderTobacco(renders("uk", { isr: true }));
  assert.equal(render.last.revalidate, undefined);
  assert.deepEqual(
    up.page.data.attributes.reviews,
    SOME_REVIEWS.data.productReviews
  );
  assert.equal(up.jsonLd.aggregateRating.ratingValue, 4.5);
});

test("a product nobody reviewed skips the reviews read and still offers the form, a reviewed one reads them once", async () => {
  for (const category of Object.keys(PRODUCT_PAGES)) {
    const { renders, answerWith, calls } = setUpProductPage(category);
    let ratingCount = 0;
    answerWith(() => {
      const { operationName } = calls.at(-1).body;
      if (operationName === "GetProductReviews") return SOME_REVIEWS;
      if (operationName === WEIGHT_VARIANTS) return WEIGHT_GROUP;
      if (operationName === "GetCompatibleParts") return NO_PARTS;
      return reviewedAnswer(category, ratingCount);
    });
    const reviewReads = () =>
      calls.filter(({ body }) => body.operationName === "GetProductReviews")
        .length;

    const empty = await renderTobacco(renders("uk"));
    assert.equal(reviewReads(), 0, category);
    assert.deepEqual(
      empty.page.data.attributes.reviews,
      { total: 0, average: null, reviews: [] },
      category
    );
    assert.equal("aggregateRating" in empty.jsonLd, false, category);

    ratingCount = 2;
    const reviewed = await renderTobacco(renders("ru"));
    assert.equal(reviewReads(), 1, category);
    assert.deepEqual(
      reviewed.page.data.attributes.reviews,
      SOME_REVIEWS.data.productReviews,
      category
    );
  }
});

test("home, catalog, brand and product pages read Strapi through the data cache", () => {
  const catalogPages = localePages.filter((page) =>
    /^app\/\[locale\]\/(tobacco|hookah|coal|accessory|bong|pod)\//.test(page)
  );
  const { CATALOG_LANDINGS, landingPath } = createLoader({})(
    join(src, "utils/catalog/catalogLandings.ts")
  );
  const registered = CATALOG_LANDINGS.map(
    (landing) => `app/[locale]/${landingPath(landing)}/page.tsx`
  );
  for (const page of registered) assert.ok(catalogPages.includes(page), page);
  const otherPages = catalogPages.filter((page) => !registered.includes(page));
  assert.equal(otherPages.length, 44);
  const subtypeModules = [
    "app/[locale]/accessory/[type]/_subtype/listing.tsx",
    "app/[locale]/accessory/[type]/_subtype/brandListing.tsx",
    "lib/subtypes.ts"
  ];
  // Catalog landings read their list only through the product list reader.
  const catalogLanding = ["lib/catalogLanding.tsx", "lib/productList.ts"];
  const landingModules = (page) =>
    page.startsWith("app/[locale]/hookah/")
      ? ["app/[locale]/hookah/_landing/listing.tsx", ...catalogLanding]
      : ["app/[locale]/bong/[type]/_landing/listing.tsx"];
  for (const page of [...catalogPages, "app/[locale]/page.tsx"]) {
    const source = [
      page,
      ...(read(page).includes("/_subtype/") ? subtypeModules : []),
      ...(read(page).includes("/_landing/") ? landingModules(page) : []),
      ...(read(page).includes('"@/lib/catalogLanding"') ? catalogLanding : [])
    ]
      .map(read)
      .join("\n");
    assert.doesNotMatch(source, /\b(getQuery|getClient)\b/, page);
    if (/^app\/\[locale\]\/(coal|accessory|bong|pod)\/page\.tsx$/.test(page)) {
      assert.match(source, /\bgetPopulatedCategoryTypes\(/, page);
      const types = read("lib/categoryTypes.ts");
      assert.doesNotMatch(types, /\b(getQuery|getClient|fetchCatalogData)\b/);
      assert.match(types, /\bgetCachedQuery\(/);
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
  const { cachedQuery, cachedCatalog, incrementalCache, render } = setUp();
  const keys = [];
  const record = async (read) => {
    const before = new Set(
      dataKeys(incrementalCache).map((key) => JSON.stringify(key))
    );
    await render(read);
    await settle();
    const added = dataKeys(incrementalCache)
      .map((key) => JSON.stringify(key))
      .filter((key) => !before.has(key));
    keys.push(added[0] ?? keys.at(-1));
  };
  const query = (variables) => () => cachedQuery({ query: QUERY, variables });
  await record(query({ locale: "uk", slug: "molfar" }));
  await record(query({ locale: "uk", slug: "molfar" }));
  await record(query({ locale: "ru", slug: "molfar" }));
  await record(query({ locale: "uk", slug: "darkside" }));
  await record(() =>
    cachedQuery({ query: OTHER_QUERY, variables: { locale: "uk" } })
  );
  await record(query({ locale: "uk" }));
  await record(() => cachedCatalog(["a,b"], async () => 1));
  await record(() => cachedCatalog(["a", "b"], async () => 2));
  await record(() => cachedCatalog(["list"], async () => 3));
  await record(() => cachedCatalog(["list"], async () => 4));

  assert.equal(keys[0], keys[1]);
  assert.equal(keys[8], keys[9]);
  const distinct = [0, 2, 3, 4, 5, 6, 7, 8].map((i) => keys[i]);
  assert.equal(new Set(distinct).size, distinct.length);
  assert.equal(await render(() => cachedCatalog(["list"], async () => 5)), 3);
});

test("lists for filters taken from the URL share a bounded set of slots and never answer for each other", async () => {
  const { cachedQuery, calls, incrementalCache, render, answerWith } = setUp();
  answerWith(({ variables }) => ({
    data: { brands: [{ name: variables.slug }] }
  }));
  const filtered = (slug) =>
    render(() =>
      cachedQuery({
        query: QUERY,
        variables: { locale: "uk", slug },
        projection: true
      })
    );
  const slugs = Array.from({ length: 1500 }, (_, index) => `filter-${index}`);
  for (const slug of slugs) await filtered(slug);
  await settle();
  const stored = dataKeys(incrementalCache).length;
  assert.ok(stored <= 1024, `${stored} entries`);
  const before = calls.length;
  for (const slug of slugs) {
    assert.deepEqual((await filtered(slug)).data.brands, [{ name: slug }]);
  }
  await settle();
  assert.ok(calls.length - before >= slugs.length - stored);
  assert.ok(dataKeys(incrementalCache).length <= 1024);
  const repeat = calls.length;
  assert.deepEqual((await filtered("filter-1499")).data.brands, [
    { name: "filter-1499" }
  ]);
  assert.equal(calls.length, repeat);
});

test("a listing read outside a prerender is served from the data cache on the second read", async () => {
  const { cachedQuery, calls, incrementalCache, render } = setUp();
  const answer = globalThis.fetch;
  const stateReads = [];
  globalThis.fetch = (url, init) => {
    if (String(url).includes(STATE_PATH)) stateReads.push(url);
    return answer(url, init);
  };
  const views = [];
  const view = () =>
    render(() => {
      views.push(workUnitAsyncStorage.getStore());
      return cachedQuery({
        query: QUERY,
        variables: { locale: "uk", slug: "listing" },
        projection: true
      });
    });
  assert.deepEqual((await view()).data, GOOD.data);
  await settle();
  assert.equal(dataKeys(incrementalCache).length, 1);
  assert.deepEqual((await view()).data, GOOD.data);
  assert.deepEqual(views, [undefined, undefined]);
  assert.equal(calls.length, 1);
  assert.equal(stateReads.length, 1);
  assert.equal(render.last.revalidate, undefined);
});

test("facet counts are stored in the bounded list slots, not only in worker memory", async () => {
  const { load, calls, incrementalCache, render, answerWith } = setUp();
  answerWith(() => ({
    data: {
      productFacets: {
        total: 3,
        groups: [{ field: "numberOf.gt", counts: [{ value: 0, count: 3 }] }]
      }
    }
  }));
  const { loadFilterFacets } = load(join(src, "lib/filterFacets.ts"));
  const request = {
    locale: "uk",
    filters: { category: { name: { eq: "hookah" } } },
    groups: [{ field: "numberOf.gt", values: [0] }]
  };
  const facets = await render(() => loadFilterFacets(request));
  assert.deepEqual(facets, { total: 3, counts: { "numberOf.gt": { 0: 3 } } });
  await settle();
  const stored = dataKeys(incrementalCache);
  assert.equal(stored.length, 1);
  assert.equal(stored[0].at(-2), "catalog-projection");
  assert.equal(calls.length, 1);
});

test("a product page is tagged with every product its compatible parts and companions list", async () => {
  const { load, render, answerWith } = setUp();
  const row = (compositeId) => ({
    name: compositeId,
    fit: "fits",
    inStock: true,
    imageUrl: null,
    compositeId,
    category: "accessory",
    brandSlug: "kaloud",
    typeSlug: "bowls",
    price: 100,
    discount: null
  });
  answerWith(({ operationName }) =>
    operationName === "GetCompatibleParts"
      ? { data: { compatibleParts: [row("10-bowl"), row("11-hose")] } }
      : { data: { companionProducts: [row("12-coal")] } }
  );
  const { loadCompatibleParts } = load(join(src, "lib/compatibleParts.ts"));
  const { loadCompanionProducts } = load(join(src, "lib/companionProducts.ts"));
  await render(
    () =>
      Promise.all([
        loadCompatibleParts("1-hookah", "uk"),
        loadCompanionProducts("1-hookah", "uk")
      ]),
    { isr: true }
  );
  for (const id of ["10-bowl", "11-hose", "12-coal"]) {
    assert.ok(render.last.tags.includes(`catalog:c:${id}`), id);
  }
});

test("a product page is tagged with its sold-out companions, so their return to stock replaces it", async () => {
  const { load, render, answerWith, calls } = setUp();
  const row = (compositeId, inStock) => ({
    name: compositeId,
    inStock,
    imageUrl: null,
    compositeId,
    category: "accessory",
    brandSlug: "kaloud",
    typeSlug: "bowls",
    price: 100,
    discount: null
  });
  answerWith(() => ({
    data: {
      companionProducts: [row("12-coal", false), row("13-tongs", true)]
    }
  }));
  const { loadCompanionProducts } = load(join(src, "lib/companionProducts.ts"));
  const shown = await render(
    () => loadCompanionProducts("1-hookah", "uk", { onPage: true }),
    { isr: true }
  );
  assert.match(calls.at(-1).body.query, /includeSoldOut: true/);
  assert.deepEqual(
    shown.map(({ compositeId }) => compositeId),
    ["13-tongs"]
  );
  for (const id of ["12-coal", "13-tongs"]) {
    assert.ok(render.last.tags.includes(`catalog:c:${id}`), id);
  }
});

test("catalog data is stored without a time limit and only by the catalog reader", () => {
  assert.deepEqual(
    sourceFiles.filter((file) =>
      /\bunstable_cache\s*\(|import\s*\{[^}]*\bunstable_cache\b/.test(
        read(file)
      )
    ),
    []
  );
  assert.deepEqual(
    sourceFiles.filter((file) =>
      /\b(revalidateTag|revalidatePath)\b/.test(read(file))
    ),
    ["lib/pagePurge.ts"]
  );
  assert.deepEqual(
    sourceFiles
      .filter((file) => /incrementalCache|CatalogCache\b/.test(read(file)))
      .sort(),
    [
      "lib/catalogPublish.ts",
      "lib/catalogRead.ts",
      "lib/catalogState.ts",
      "lib/nextStore.ts",
      "lib/pagePurge.ts"
    ]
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
    read("app/sitemap.xml/route.ts"),
    /export const dynamic = "force-dynamic";/
  );
});

test("every catalog fill names its publication and is never shared by Apollo across publications", () => {
  const server = read("lib/server.tsx");
  assert.match(server, /queryDeduplication: false/);
  assert.match(server, /"x-catalog-revision": revision/);
  assert.match(server, /uri: `\$\{STRAPI_URL\}\$\{CATALOG_GRAPHQL_PATH\}`/);
  assert.equal(
    server.match(/\bcatalogClient\s*\.(query|watchQuery)\(/g).length,
    2
  );
  for (const call of server.match(
    /catalogClient\s*\.(?:query|watchQuery)\(\{[^}]*\}/g
  )) {
    assert.match(call, /context/);
  }
});

test("product pages read their product by locale and composite ID and answer 404 through the reader", () => {
  for (const page of Object.values(PRODUCT_PAGES)) {
    const source = read(page);
    assert.match(
      source,
      /\.\.\.productReadSettings\(getLocale\(params\), params\.\w+Id\)/,
      page
    );
    assert.match(source, /await confirmCatalogRender\(\);/, page);
    assert.match(
      source,
      /return catalogNotFound\(`\$\{getLocale\(params\)\}:/,
      page
    );
    assert.doesNotMatch(source, /\bnotFound\(\)/, page);
  }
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
  "app/[locale]/accessory/[type]/[brand]/page.tsx",
  "app/[locale]/bong/[type]/[brand]/page.tsx",
  "app/[locale]/pod/[type]/[brand]/page.tsx"
];

test("brand pages read the brand without a locale, as their metadata does", () => {
  for (const page of BRAND_PAGES) {
    assert.doesNotMatch(
      read(page),
      /getCachedQuery\(\{\s*params,\s*query: GET_BRAND_BY_SLUG_QUERY/,
      page
    );
  }
});

test("an unknown brand renders a 404 instead of crashing on empty data", () => {
  for (const page of BRAND_PAGES) {
    const guards = read(page).match(
      /if \(!data\.brands\?\.data\?\.length\) notFound\(\);/g
    );
    assert.equal(guards?.length, 2, page);
  }
});

test("preview deployments keep their own catalog entries and production keys ignore the deployment", async (t) => {
  const previous = Object.fromEntries(
    ["VERCEL_ENV", "VERCEL_DEPLOYMENT_ID"].map((key) => [key, process.env[key]])
  );
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const keysFor = async (environment, id) => {
    process.env.VERCEL_ENV = environment;
    process.env.VERCEL_DEPLOYMENT_ID = id;
    const { cachedCatalog, incrementalCache, render } = setUp();
    await render(() =>
      cachedCatalog(["products", "translations"], async () => id)
    );
    await settle();
    return dataKeys(incrementalCache).map((key) => JSON.stringify(key));
  };
  const [oldPreview] = await keysFor("preview", "dpl_old");
  const [newPreview] = await keysFor("preview", "dpl_new");
  const [oldProduction] = await keysFor("production", "dpl_production_old");
  const [newProduction] = await keysFor("production", "dpl_production_new");
  assert.notEqual(oldPreview, newPreview);
  assert.match(oldPreview, /"preview","dpl_old"/);
  assert.equal(oldProduction, newProduction);
  assert.doesNotMatch(oldProduction, /dpl_/);
});

test("an offline state read never asks the CMS: it answers from the remembered state or the shared copy", async () => {
  const { load, incrementalCache, catalog } = setUp();
  const state = load(join(src, "lib/catalogState.ts"));
  state.resetCatalogStateForTests();
  const answer = globalThis.fetch;
  const stateReads = [];
  globalThis.fetch = (url, init) => {
    if (String(url).includes(STATE_PATH)) stateReads.push(String(url));
    return answer(url, init);
  };
  const offline = () =>
    state.currentCatalogState(incrementalCache, {
      authoritative: false,
      offline: true
    });

  await assert.rejects(offline(), { code: "STATE_UNAVAILABLE" });
  assert.deepEqual(stateReads, []);

  const live = await state.currentCatalogState(incrementalCache, {
    authoritative: true
  });
  const asked = stateReads.length;
  catalog.publish({ all: true });
  assert.equal((await offline()).state.revision, live.state.revision);
  assert.equal(stateReads.length, asked);

  await state.confirmPublishedState(incrementalCache, { revision: 0 });
  state.resetCatalogStateForTests();
  const confirmed = stateReads.length;
  assert.equal((await offline()).state.revision, catalog.get().revision);
  assert.equal(stateReads.length, confirmed);
});
