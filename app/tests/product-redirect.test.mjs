import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const { NextRequest } = appRequire("next/server");

const route = createLoader({})(join(src, "utils/seo/productRoute.ts"));
const {
  isProductPath,
  parseOdId,
  parseProductUrl,
  productRedirectPath,
  productUrl,
  productPathApiUrl
} = route;

const TOBACCO = ["tobacco", "darkside", "443-cola"];
const COAL = ["coal", "kokosove", "crown", "600-coco"];

const relation = (attributes) => ({ data: { attributes } });
const row = ({ category, type, brand, compositeId, odId }) => ({
  attributes: {
    compositeId,
    odId,
    category: relation({ name: category }),
    type: type ? relation({ slugType: type }) : { data: null },
    brand: relation({ slug: brand })
  }
});
const TOBACCO_ROW = row({
  category: "tobacco",
  brand: "darkside",
  compositeId: "443-cola",
  odId: 443
});

test("the product number is the leading integer of a short last segment", () => {
  for (const [segment, odId] of [
    ["443-product-391", 443],
    ["443", 443],
    ["0443-old-name", 443],
    ["2147483647-max", 2147483647],
    [`5-${"a".repeat(198)}`, 5]
  ]) {
    assert.equal(parseOdId(segment), odId, segment);
  }
  for (const segment of [
    "abc",
    "product-443",
    "443abc",
    "-443",
    "0",
    "0-zero",
    "2147483648-too-big",
    "99999999999999999999",
    `5-${"a".repeat(199)}`,
    ""
  ]) {
    assert.equal(parseOdId(segment), undefined, segment);
  }
});

test("only product-shaped URLs of a known locale with a product number are parsed", () => {
  assert.deepEqual(parseProductUrl("/uk/tobacco/darkside/443-cola"), {
    locale: "uk",
    path: TOBACCO
  });
  assert.deepEqual(parseProductUrl("/ru/coal/kokosove/crown/600-coco"), {
    locale: "ru",
    path: COAL
  });
  assert.deepEqual(parseProductUrl("/uk/hookah/alpha%20x/500-zeus%C3%A9"), {
    locale: "uk",
    path: ["hookah", "alpha x", "500-zeusé"]
  });
  for (const pathname of [
    "/",
    "/uk",
    "/uk/tobacco",
    "/uk/tobacco/darkside",
    "/uk/tobacco/darkside/443-cola/extra",
    "/uk/tobacco/darkside/cola",
    "/uk/tobacco/darkside/2147483648-x",
    `/uk/tobacco/darkside/1-${"a".repeat(300)}`,
    "/uk/coal/crown/600-coco",
    "/uk/accessory/chasha/oblako",
    "/uk/cola/kokosove/crown/600-coco",
    "/en/tobacco/darkside/443-cola",
    "/uk/tobacco//443-cola",
    "/uk/search/x/1",
    "/uk/cart/checkout"
  ]) {
    assert.equal(parseProductUrl(pathname), undefined, pathname);
  }
});

test("parseProductUrl ignores sub-category paths", () => {
  assert.equal(
    parseProductUrl("/uk/accessory/chasha/hlyniani/123-gorilla"),
    undefined
  );
  assert.equal(
    parseProductUrl("/ru/accessory/chasha/elektronni/5-x"),
    undefined
  );
  assert.deepEqual(parseProductUrl("/uk/accessory/chasha/gorilla/123-x"), {
    locale: "uk",
    path: ["accessory", "chasha", "gorilla", "123-x"]
  });
  assert.deepEqual(parseProductUrl("/uk/accessory/kolbi/hlyniani/123-x"), {
    locale: "uk",
    path: ["accessory", "kolbi", "hlyniani", "123-x"]
  });
});

test("only well-formed product paths can become a redirect", () => {
  assert.equal(isProductPath(TOBACCO), true);
  assert.equal(isProductPath(COAL), true);
  assert.equal(isProductPath(["hookah", "альфа", "1-зевс"]), true);
  for (const path of [
    null,
    "tobacco/darkside/443-cola",
    [],
    ["tobacco", "darkside"],
    ["coal", "crown", "600-coco"],
    ["cola", "kokosove", "crown", "600-coco"],
    ["tobacco", "", "443-cola"],
    ["tobacco", "..", "443-cola"],
    ["tobacco", "a/b", "443-cola"],
    ["tobacco", "a\\b", "443-cola"],
    ["tobacco", "a\nb", "443-cola"],
    ["tobacco", 5, "443-cola"],
    ["tobacco", "x".repeat(201), "443-cola"]
  ]) {
    assert.equal(isProductPath(path), false, JSON.stringify(path));
  }
});

test("a redirect is due only when the canonical path differs, and keeps the query", () => {
  const requested = (path, locale = "uk") => ({ locale, path });
  assert.equal(productRedirectPath(requested(TOBACCO), TOBACCO), undefined);
  assert.equal(productRedirectPath(requested(TOBACCO), null), undefined);
  assert.equal(productRedirectPath(requested(TOBACCO), undefined), undefined);
  assert.equal(
    productRedirectPath(requested(["tobacco", "darkside", "443-old"]), TOBACCO),
    "/uk/tobacco/darkside/443-cola"
  );
  assert.equal(
    productRedirectPath(
      requested(["tobacco", "darkside", "443-old"]),
      TOBACCO,
      "?utm_source=google&gclid=1"
    ),
    "/uk/tobacco/darkside/443-cola?utm_source=google&gclid=1"
  );
  assert.equal(
    productRedirectPath(requested(["tobacco", "wrong", "443-cola"]), TOBACCO),
    "/uk/tobacco/darkside/443-cola"
  );
  assert.equal(
    productRedirectPath(requested(["hookah", "alpha", "600-coco"], "ru"), COAL),
    "/ru/coal/kokosove/crown/600-coco"
  );
  for (const canonical of [
    ["tobacco", "//evil.example", "443-cola"],
    ["tobacco", "https:", "443-cola"],
    ["tobacco", "darkside", "\\evil"]
  ]) {
    const target = productRedirectPath(
      requested(["tobacco", "darkside", "443-old"]),
      canonical
    );
    assert.ok(
      target === undefined ||
        new URL(target, "https://store.example").origin ===
          "https://store.example",
      String(target)
    );
    assert.doesNotMatch(String(target), /\/\/|\\|:/);
  }
  assert.equal(
    productRedirectPath(requested(["tobacco", "x", "443-old"], "en"), TOBACCO),
    undefined
  );
});

test("the canonical URL round-trips through the parser without another redirect", () => {
  for (const path of [
    TOBACCO,
    COAL,
    ["hookah", "alpha x", "500-zeusé"],
    ["bong", "bonhy", "storm-hookah", "12-ufo"]
  ]) {
    const url = productUrl("ru", path);
    const parsed = parseProductUrl(new URL(url, "https://x.example").pathname);
    assert.deepEqual(parsed, { locale: "ru", path });
    assert.equal(productRedirectPath(parsed, path), undefined);
  }
  assert.equal(
    productPathApiUrl("uk", "443-a/b c"),
    "/api/product-path/uk/443-a%2Fb%20c"
  );
});

const setUpLookup = (answer) => {
  const calls = [];
  const entries = new Map();
  const lookup = createLoader({
    "@/lib/catalogProducts": {
      loadCatalogProducts: () =>
        assert.fail("A product request read the entire catalog")
    },
    "@/lib/server": {
      cachedCatalog: async (key, load) => {
        const cacheKey = JSON.stringify(key);
        if (!entries.has(cacheKey)) entries.set(cacheKey, await load());
        return entries.get(cacheKey);
      },
      fetchCatalogData: async (query, variables, signal) => {
        const name = query.definitions.find(
          (d) => d.kind === "OperationDefinition"
        ).name.value;
        calls.push({ name, variables });
        return answer(name, variables, signal);
      }
    }
  })(join(src, "lib/productRoute.ts"));
  return { find: lookup.findProductPath, entries, calls };
};

const connection = (data) => ({ data });
const productKey = (compositeId, odId) => ({
  attributes: { compositeId, odId }
});
const pathRows = (rows, published = []) => ({
  paths: connection(rows),
  published: connection(published.map((id) => productKey(id)))
});

test("a cold exact route does one filtered lookup and a cached exact route does none", async () => {
  const { find, calls } = setUpLookup((_name, { ids, limit, translated }) => {
    assert.deepEqual(ids, ["443-cola"]);
    assert.equal(limit, 1);
    assert.equal(translated, false);
    return pathRows([TOBACCO_ROW]);
  });
  assert.deepEqual(await find("uk", "443-cola"), TOBACCO);
  assert.deepEqual(await find("uk", "443-cola"), TOBACCO);
  assert.equal(calls.length, 1);
});

test("a numeric alias resolves through the effective UK number and a published RU key", async () => {
  const newOwner = row({
    category: "coal",
    type: "kokosove",
    brand: "crown",
    compositeId: "443-cola",
    odId: 600
  });
  const { find } = setUpLookup((name, { number, ids, translated }) => {
    if (name === "GetProductRouteCandidates") {
      return {
        candidates: connection(
          number === 600
            ? [productKey("600-untranslated"), productKey("443-cola")]
            : [productKey("443-cola")]
        )
      };
    }
    assert.equal(translated, true);
    if (!ids.includes("443-cola")) return pathRows([]);
    return pathRows(
      [
        ...(ids.includes("600-untranslated")
          ? [productKey("600-untranslated", 600)]
          : []),
        newOwner,
        TOBACCO_ROW
      ].slice(0, ids.length === 1 ? 1 : undefined),
      ["443-cola"]
    );
  });
  const path = ["coal", "kokosove", "crown", "443-cola"];
  assert.deepEqual(await find("ru", "600-old"), path);
  assert.equal(await find("ru", "443-old"), undefined);
  assert.deepEqual(await find("ru", "443-cola"), path);
});

test("only a previously confirmed alias can redirect while the origin is down", async () => {
  let available = true;
  const { find } = setUpLookup((name, { ids }) => {
    if (!available) throw new Error("origin unavailable");
    if (name === "GetProductRouteCandidates") {
      return { candidates: connection([productKey("443-cola")]) };
    }
    return pathRows(ids.includes("443-cola") ? [TOBACCO_ROW] : []);
  });
  assert.deepEqual(await find("uk", "443-yesterday"), TOBACCO);
  available = false;
  assert.deepEqual(await find("uk", "443-yesterday"), TOBACCO);
  assert.deepEqual(await find("uk", "443-cola"), TOBACCO);
  await assert.rejects(find("uk", "443-unconfirmed"), /origin unavailable/);
});

test("concurrent cold requests for one URL share the origin request", async () => {
  const { find, calls } = setUpLookup(async () => {
    await new Promise((done) => setImmediate(done));
    return pathRows([TOBACCO_ROW]);
  });
  const results = await Promise.all(
    Array.from({ length: 8 }, () => find("uk", "443-cola"))
  );
  assert.deepEqual(results, Array(8).fill(TOBACCO));
  assert.equal(calls.length, 1);
});

test("warm numeric redirects still yield to a differently numbered exact product", async () => {
  const legacy = row({
    category: "hookah",
    brand: "alpha",
    compositeId: "443",
    odId: 900
  });
  const { find, entries } = setUpLookup((name, { ids }) => {
    if (name === "GetProductRouteCandidates") {
      return { candidates: connection([productKey("443-cola")]) };
    }
    if (ids.includes("443")) return pathRows([legacy]);
    return pathRows(ids.includes("443-cola") ? [TOBACCO_ROW] : []);
  });
  for (let i = 0; i < 50; i++) {
    assert.deepEqual(await find("uk", `443-old-${i}`), TOBACCO);
  }
  assert.deepEqual(await find("uk", "443"), ["hookah", "alpha", "443"]);
  assert.ok(
    entries.size < 25,
    "arbitrary suffixes must not allocate permanent cache keys"
  );
});

test("a catalog refresh during a lookup cannot publish the old result to new requests", async () => {
  const { promise: started, resolve: start } = Promise.withResolvers();
  const { promise: gate, resolve: release } = Promise.withResolvers();
  let wait = true;
  const updated = row({
    category: "hookah",
    brand: "ember",
    compositeId: "443-cola",
    odId: 443
  });
  const { find, entries } = setUpLookup(async () => {
    if (wait) {
      start();
      await gate;
      return pathRows([TOBACCO_ROW]);
    }
    return pathRows([updated]);
  });
  const old = find("uk", "443-cola");
  await started;
  entries.clear();
  wait = false;
  const expected = ["hookah", "ember", "443-cola"];
  assert.deepEqual(await find("uk", "443-cola"), expected);
  release();
  assert.deepEqual(await old, expected);
  assert.deepEqual(await find("uk", "443-cola"), expected);
});

test("duplicates filling the candidate page can still yield a definitive absence", async () => {
  const { find } = setUpLookup((name, { before, withPath }) => {
    if (name === "GetProductRouteCandidates") {
      return {
        candidates: connection(
          before ? [] : Array(250).fill(productKey("443-cola"))
        )
      };
    }
    return pathRows(withPath ? [] : [productKey("443-cola", 444)]);
  });
  assert.equal(await find("ru", "443-old"), undefined);
});

test("a RU translation below the first UK candidate page still owns its numeric redirect", async () => {
  const top = Array.from({ length: 250 }, (_, i) =>
    productKey(`443-${999 - i}`)
  );
  const { find } = setUpLookup((name, { before, ids, withPath }) => {
    if (name === "GetProductRouteCandidates")
      return {
        candidates: connection(before ? [productKey("443-700")] : top),
        lowest: connection([productKey("443-001")])
      };
    if (name === "GetPublishedProductRouteKeys")
      return { published: connection([productKey("443-002")]) };
    if (ids.includes("443-002"))
      return pathRows(
        [
          row({
            category: "tobacco",
            brand: "darkside",
            compositeId: "443-002",
            odId: 443
          })
        ],
        ["443-002"]
      );
    return pathRows(
      withPath
        ? []
        : top.map(({ attributes }) => productKey(attributes.compositeId, 443))
    );
  });
  assert.deepEqual(await find("ru", "443-old"), [
    "tobacco",
    "darkside",
    "443-002"
  ]);
});

test("two inconclusive windows cannot create a false miss or permanent redirect", async () => {
  const top = Array.from({ length: 250 }, (_, i) =>
    productKey(`443-${999 - i}`)
  );
  const unrelated = Array.from({ length: 250 }, (_, i) =>
    productKey(`443-${699 - i}`, 444)
  );
  const { find } = setUpLookup((name, { before, withPath }) => {
    if (name === "GetProductRouteCandidates")
      return {
        candidates: connection(before ? [productKey("443-700")] : top),
        lowest: connection([productKey("443-001")])
      };
    if (name === "GetPublishedProductRouteKeys")
      return { published: connection(unrelated) };
    return pathRows(withPath ? [] : unrelated);
  });
  await assert.rejects(find("ru", "443-old"), /lookup limit/);
});

test("an origin failure or miss cannot poison the next route lookup", async () => {
  let recovering = true;
  const { find, calls } = setUpLookup((name) => {
    if (recovering) throw new Error("origin unavailable");
    return name === "GetProductRouteCandidates"
      ? { candidates: connection([]) }
      : pathRows([]);
  });
  await assert.rejects(find("uk", "443-old"), /origin unavailable/);
  recovering = false;
  assert.equal(await find("uk", "443-old"), undefined);
  const count = calls.length;
  assert.equal(await find("uk", "443-old"), undefined);
  assert.ok(calls.length > count);
  assert.equal(await find("uk", "not-a-number"), undefined);
});

test("the catalog index shares the sitemap cache entry", () => {
  const keys = [];
  const { loadCatalogProducts } = createLoader({
    "@/lib/server": {
      cachedCatalog: (key) => keys.push(key),
      fetchCatalogData: () => assert.fail("not loaded here")
    }
  })(join(src, "lib/catalogProducts.ts"));
  loadCatalogProducts();
  const { GET_SITEMAP_PRODUCTS_QUERY, GET_SITEMAP_TRANSLATIONS_QUERY } =
    createLoader({})(join(src, "query/schema.ts"));
  const { print } = appRequire("graphql");
  assert.deepEqual(keys, [
    [print(GET_SITEMAP_PRODUCTS_QUERY), print(GET_SITEMAP_TRANSLATIONS_QUERY)]
  ]);
  assert.match(print(GET_SITEMAP_PRODUCTS_QUERY), /\bodId\b/);
});

test("the path endpoint answers JSON for known locales only", async () => {
  const asked = [];
  const handler = createLoader({
    "@/lib/productRoute": {
      findProductPath: async (locale, compositeId) => {
        asked.push([locale, compositeId]);
        return compositeId === "443-old" ? TOBACCO : undefined;
      }
    }
  })(join(src, "app/api/product-path/[locale]/[compositeId]/route.ts"));
  assert.equal(handler.dynamic, "force-dynamic");

  const call = (locale, compositeId) =>
    handler.GET(new Request("https://x.example"), {
      params: { locale, compositeId }
    });
  let response = await call("uk", "443-old");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { path: TOBACCO });
  response = await call("ru", "1-none");
  assert.deepEqual(await response.json(), { path: null });
  response = await call("en", "443-old");
  assert.equal(response.status, 404);
  assert.deepEqual(asked, [
    ["uk", "443-old"],
    ["ru", "1-none"]
  ]);
});

test("an unavailable source returns a retryable uncached error", async (t) => {
  t.mock.method(console, "error", () => {});
  const { GET } = createLoader({
    "@/lib/productRoute": {
      findProductPath: async () => {
        throw new Error("unavailable");
      }
    }
  })(join(src, "app/api/product-path/[locale]/[compositeId]/route.ts"));
  const response = await GET(new Request("https://x.example"), {
    params: { locale: "uk", compositeId: "443-old" }
  });
  assert.equal(response.status, 503);
  assert.match(response.headers.get("cache-control"), /no-store/);
  assert.deepEqual(await response.json(), { path: null });
});

const setUpMiddleware = (t, answer) => {
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return answer(String(url));
  };
  console.error = () => {};
  t.after(() => {
    globalThis.fetch = originalFetch;
    console.error = originalError;
  });
  const { productRedirect } = createLoader({})(
    join(src, "lib/productRedirect.ts")
  );
  const request = (path, init) =>
    productRedirect(new NextRequest(`https://store.example${path}`, init));
  return { calls, request };
};

test("an outdated product URL is redirected permanently to the canonical one", async (t) => {
  const { calls, request } = setUpMiddleware(t, () =>
    Response.json({ path: TOBACCO })
  );
  for (const [path, location] of [
    ["/uk/tobacco/darkside/443-old-name", "/uk/tobacco/darkside/443-cola"],
    ["/uk/tobacco/wrong-brand/443-cola", "/uk/tobacco/darkside/443-cola"],
    ["/uk/hookah/alpha/443-cola", "/uk/tobacco/darkside/443-cola"],
    [
      "/uk/tobacco/darkside/443?utm_source=google&utm_campaign=x&page=2",
      "/uk/tobacco/darkside/443-cola?utm_source=google&utm_campaign=x&page=2"
    ]
  ]) {
    const response = await request(path, {
      headers: { "sec-fetch-dest": "document" }
    });
    assert.equal(response.status, 308, path);
    assert.equal(
      response.headers.get("location"),
      `https://store.example${location}`,
      path
    );
  }
  assert.deepEqual(
    calls.map(({ url }) => url),
    [
      "https://store.example/api/product-path/uk/443-old-name",
      "https://store.example/api/product-path/uk/443-cola",
      "https://store.example/api/product-path/uk/443-cola",
      "https://store.example/api/product-path/uk/443"
    ]
  );
  for (const { init } of calls) {
    assert.equal(init.redirect, "manual");
    assert.ok(init.signal instanceof AbortSignal);
  }
});

test("the canonical URL and unknown products pass through to the page", async (t) => {
  const { request } = setUpMiddleware(t, (url) =>
    Response.json({ path: url.endsWith("/443-cola") ? TOBACCO : null })
  );
  assert.equal(await request("/uk/tobacco/darkside/443-cola"), undefined);
  assert.equal(
    await request("/uk/tobacco/darkside/443-cola?utm_source=x"),
    undefined
  );
  assert.equal(await request("/uk/tobacco/darkside/999-missing"), undefined);
});

test("the lookup runs only for document requests to product URLs", async (t) => {
  const { calls, request } = setUpMiddleware(t, () =>
    Response.json({ path: TOBACCO })
  );
  for (const path of [
    "/uk",
    "/uk/tobacco",
    "/uk/tobacco/darkside",
    "/uk/tobacco/darkside/no-number",
    `/uk/tobacco/darkside/1-${"a".repeat(300)}`,
    "/uk/tobacco/darkside/2147483648-x"
  ]) {
    assert.equal(await request(path), undefined, path);
  }
  for (const destination of ["empty", "script", "image"]) {
    assert.equal(
      await request("/uk/tobacco/darkside/443-old", {
        headers: { "sec-fetch-dest": destination }
      }),
      undefined
    );
  }
  assert.equal(
    await request("/uk/tobacco/darkside/443-old", { method: "POST" }),
    undefined
  );
  assert.equal(calls.length, 0);
});

test("the visitor cookie reaches the lookup only outside production", async (t) => {
  const previous = process.env.VERCEL_ENV;
  t.after(() => {
    if (previous === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = previous;
  });
  const { calls, request } = setUpMiddleware(t, () =>
    Response.json({ path: TOBACCO })
  );
  const withCookie = { headers: { cookie: "_vercel_jwt=abc" } };
  for (const env of ["preview", undefined, "production"]) {
    if (env === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = env;
    const response = await request("/uk/tobacco/darkside/443-old", withCookie);
    assert.equal(response.status, 308, env);
  }
  assert.deepEqual(
    calls.map(({ init }) => init.headers.cookie),
    ["_vercel_jwt=abc", "_vercel_jwt=abc", undefined]
  );
});

test("a failed or malformed lookup lets the request through instead of failing it", async (t) => {
  for (const answer of [
    () => {
      throw new TypeError("fetch failed");
    },
    () => new Response("down", { status: 500 }),
    () =>
      new Response(null, {
        status: 307,
        headers: { location: "https://evil.example/x" }
      }),
    () => new Response("not json", { status: 200 }),
    () => Response.json(null),
    () => Response.json({ path: "tobacco/darkside/443-cola" }),
    () => Response.json({ path: "https://evil.example/uk/tobacco/a/1" }),
    () => Response.json({ path: ["tobacco", "//evil.example", "443-cola"] }),
    () => Response.json({ path: ["tobacco", "darkside"] }),
    () => Response.json({ path: ["cola", "a", "b", "443-cola"] }),
    () => Response.json({ path: ["tobacco", "..", "443-cola"] })
  ]) {
    const { request } = setUpMiddleware(t, answer);
    assert.equal(
      await request("/uk/tobacco/darkside/443-old"),
      undefined,
      String(answer)
    );
  }
});

test("the middleware never runs for the lookup endpoint", () => {
  const { pathToRegexp } = appRequire("next/dist/compiled/path-to-regexp");
  const { config } = createLoader({
    "next-intl/middleware": { __esModule: true, default: () => () => null },
    "@/utils/navigation": {}
  })(join(src, "middleware.ts"));
  for (const path of [
    "/api/product-path/uk/443-cola",
    "/api/product-path/ru/1",
    "/api/product-path"
  ]) {
    for (const pattern of config.matcher) {
      assert.equal(
        pathToRegexp(pattern).test(path),
        false,
        `${pattern} ${path}`
      );
    }
  }
  assert.ok(
    config.matcher.some((pattern) =>
      pathToRegexp(pattern).test("/uk/tobacco/darkside/443-cola")
    )
  );
  assert.ok(productPathApiUrl("uk", "1").startsWith("/api/"));
});

test("middleware redirects before the locale handling", async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ path: COAL });
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const middleware = createLoader({
    "next-intl/middleware": {
      __esModule: true,
      default: () => () => "locale response"
    },
    "@/utils/navigation": {}
  })(join(src, "middleware.ts")).default;

  const misspelled = await middleware(
    new NextRequest("https://store.example/uk/cola/kokosove/crown/600-coco")
  );
  assert.equal(misspelled, "locale response");
  const moved = await middleware(
    new NextRequest("https://store.example/uk/coal/x/crown/600-coco")
  );
  assert.equal(moved.status, 308);
  assert.equal(
    moved.headers.get("location"),
    "https://store.example/uk/coal/kokosove/crown/600-coco"
  );
  assert.equal(
    await middleware(
      new NextRequest("https://store.example/uk/coal/kokosove/crown/600-coco")
    ),
    "locale response"
  );
});
