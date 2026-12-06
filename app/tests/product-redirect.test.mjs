import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const { NextRequest } = appRequire("next/server");
const { print } = appRequire("graphql");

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
  for (const path of [TOBACCO, COAL, ["hookah", "alpha x", "500-zeusé"]]) {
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

const { GET_PRODUCT_ROUTE_QUERY } = createLoader({})(
  join(src, "query/productRoute.ts")
);

const LEGACY = ["hookah", "ember", "808"];
const routeOf = (compositeId, number, path) => ({ compositeId, number, path });
const COLA = routeOf("443-cola", 443, TOBACCO);
const COCO = routeOf("600-coco", 600, COAL);
const PRESENT = routeOf("808-present", 808, ["coal", "x", "y", "808-present"]);
const OLD_808 = routeOf("808", 809, LEGACY);
// Strapi's answers for a few requested segments: the exact product and the owner of the number.
const SOURCE = {
  uk: {
    "443-cola": { exact: COLA, byNumber: COLA },
    "443-old": { exact: null, byNumber: COLA },
    808: { exact: OLD_808, byNumber: PRESENT },
    "808-old": { exact: null, byNumber: PRESENT },
    "809-old": { exact: null, byNumber: OLD_808 },
    "600-coco": { exact: COCO, byNumber: COCO }
  },
  ru: {
    "600-coco": { exact: COCO, byNumber: COCO },
    "600-old": { exact: null, byNumber: COCO }
  }
};
const ABSENT = { exact: null, byNumber: null };

// A Strapi stand-in for the route query that records every request.
const setUpRoute = ({
  answer = (locale, id) => SOURCE[locale][id] ?? ABSENT
} = {}) => {
  const calls = [];
  const cache = new Map();
  const hooks = {};
  const route = createLoader({
    "@/lib/catalogProducts": new Proxy(
      {},
      { get: () => assert.fail("the route lookup must not load the catalog") }
    ),
    "@/lib/server": {
      cachedCatalog: async (key, load) => {
        const id = JSON.stringify(key);
        if (cache.has(id)) return structuredClone(cache.get(id));
        const value = await load();
        cache.set(id, structuredClone(value));
        return value;
      },
      fetchCatalogData: async (query, variables, signal) => {
        assert.equal(query, GET_PRODUCT_ROUTE_QUERY);
        assert.ok(signal instanceof AbortSignal);
        calls.push(variables);
        await hooks.answer?.(variables);
        const { locale, compositeId } = variables;
        return { productRoute: structuredClone(answer(locale, compositeId)) };
      }
    }
  })(join(src, "lib/productRoute.ts"));
  return { calls, cache, hooks, findProductPath: route.findProductPath };
};

test("the lookup asks Strapi for one segment and returns its path", async () => {
  const { calls, findProductPath } = setUpRoute();
  assert.deepEqual(await findProductPath("uk", "443-old"), TOBACCO);
  // An exact product wins over the owner of its number, even for an all-digit composite ID.
  assert.deepEqual(await findProductPath("uk", "808"), LEGACY);
  assert.deepEqual(await findProductPath("uk", "808-old"), PRESENT.path);
  assert.deepEqual(await findProductPath("uk", "809-old"), LEGACY);
  assert.deepEqual(await findProductPath("ru", "600-old"), COAL);
  assert.equal(await findProductPath("ru", "443-cola"), undefined);
  assert.equal(await findProductPath("uk", "999-missing"), undefined);
  assert.deepEqual(calls, [
    { locale: "uk", compositeId: "443-old" },
    { locale: "uk", compositeId: "808" },
    { locale: "uk", compositeId: "808-old" },
    { locale: "uk", compositeId: "809-old" },
    { locale: "ru", compositeId: "600-old" },
    { locale: "ru", compositeId: "443-cola" },
    { locale: "uk", compositeId: "999-missing" }
  ]);
});

test("segments without a product number never reach Strapi", async () => {
  const { calls, findProductPath } = setUpRoute();
  for (const id of [
    "catalog-heritage",
    "0-amber",
    "2147483648-amber",
    `77-${"a".repeat(198)}`
  ]) {
    assert.equal(await findProductPath("uk", id), undefined, id);
  }
  assert.deepEqual(calls, []);
});

test("an answer that does not fit the requested segment fails the lookup", async () => {
  const wrong = [
    { exact: routeOf("443-other", 443, TOBACCO), byNumber: null },
    { exact: null, byNumber: routeOf("443-cola", 444, TOBACCO) },
    {
      exact: routeOf("443-old", "443", ["tobacco", "a", "443-old"]),
      byNumber: null
    },
    { exact: null, byNumber: routeOf("443-cola", 443, "x/443-cola") },
    { exact: null, byNumber: routeOf("443-cola", 443, ["tobacco", 1]) },
    {
      exact: null,
      byNumber: routeOf("443-cola", 443, ["tobacco", "a", "443-x"])
    },
    { exact: null },
    null
  ];
  for (const answer of wrong) {
    const { cache, findProductPath } = setUpRoute({ answer: () => answer });
    await assert.rejects(
      findProductPath("uk", "443-old"),
      /invalid product route/,
      JSON.stringify(answer)
    );
    assert.equal(cache.size, 0);
  }
});

test("only exact answers are cached", async () => {
  const { calls, cache, findProductPath } = setUpRoute();
  assert.deepEqual(await findProductPath("ru", "600-coco"), COAL);
  assert.deepEqual(await findProductPath("uk", "600-coco"), COAL);
  assert.deepEqual(await findProductPath("uk", "808"), LEGACY);
  const before = calls.length;
  assert.deepEqual(await findProductPath("ru", "600-coco"), COAL);
  assert.deepEqual(await findProductPath("uk", "600-coco"), COAL);
  assert.deepEqual(await findProductPath("uk", "808"), LEGACY);
  assert.equal(calls.length, before);
  assert.deepEqual(
    [...cache.keys()].map((key) => JSON.parse(key)),
    [
      [print(GET_PRODUCT_ROUTE_QUERY), "ru", "600-coco"],
      [print(GET_PRODUCT_ROUTE_QUERY), "uk", "600-coco"],
      [print(GET_PRODUCT_ROUTE_QUERY), "uk", "808"]
    ]
  );

  for (const id of ["600-old", "600-old", "123456-x", "123457-x", "443"]) {
    await findProductPath("uk", id);
  }
  assert.equal(cache.size, 3);
  assert.equal(calls.length, before + 5);
});

test("concurrent lookups of one URL share a single Strapi request", async () => {
  const { calls, hooks, findProductPath } = setUpRoute();
  let release;
  hooks.answer = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  const pending = Array.from({ length: 4 }, () =>
    findProductPath("uk", "443-old")
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 1);
  release();
  for (const result of await Promise.all(pending)) {
    assert.deepEqual(result, TOBACCO);
  }
  hooks.answer = undefined;
  assert.deepEqual(await findProductPath("uk", "443-old"), TOBACCO);
  assert.equal(calls.length, 2);
});

test("a failed lookup is reported, never cached, and retried next time", async () => {
  const { calls, cache, hooks, findProductPath } = setUpRoute();
  hooks.answer = () => {
    throw new Error("Strapi is down");
  };
  await assert.rejects(findProductPath("uk", "443-cola"), /Strapi is down/);
  await assert.rejects(findProductPath("ru", "600-coco"), /Strapi is down/);
  assert.equal(cache.size, 0);
  hooks.answer = undefined;
  assert.deepEqual(await findProductPath("uk", "443-cola"), TOBACCO);
  assert.deepEqual(await findProductPath("ru", "600-coco"), COAL);
  assert.equal(calls.length, 4);
  assert.equal(cache.size, 2);
});

test("a slow Strapi answer fails the lookup instead of holding it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { cache, hooks, findProductPath } = setUpRoute();
  hooks.answer = () => new Promise(() => {});
  const pending = findProductPath("uk", "443-cola");
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(5_000);
  await assert.rejects(pending, /did not answer the product route lookup/);
  assert.equal(cache.size, 0);
});

test("the route lookup reads one segment, not a list or the sitemap", () => {
  for (const file of ["lib/productRoute.ts", "lib/productRouteSource.ts"]) {
    const source = readFileSync(join(src, file), "utf8");
    assert.doesNotMatch(source, /catalogProducts|SITEMAP|loadCatalog/, file);
  }
  const query = print(GET_PRODUCT_ROUTE_QUERY);
  assert.match(
    query,
    /productRoute\(locale: \$locale, compositeId: \$compositeId\)/
  );
  assert.doesNotMatch(query, /products|filters|pagination|\$page\b/);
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

test("a failed path lookup answers 503 without logging the requested URL", async (t) => {
  const logged = [];
  const originalError = console.error;
  console.error = (...args) => logged.push(args);
  t.after(() => {
    console.error = originalError;
  });
  const handler = createLoader({
    "@/lib/productRoute": {
      findProductPath: async (_locale, compositeId) => {
        throw new Error("Upstream lookup failed for " + compositeId);
      }
    }
  })(join(src, "app/api/product-path/[locale]/[compositeId]/route.ts"));
  const response = await handler.GET(new Request("https://x.example"), {
    params: { locale: "uk", compositeId: "443-secret-probe" }
  });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { path: null });
  assert.deepEqual(logged, [["Product path lookup failed"]]);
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
