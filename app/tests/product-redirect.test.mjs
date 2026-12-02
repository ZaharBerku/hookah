import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const { NextRequest } = appRequire("next/server");

const route = createLoader({})(join(src, "utils/seo/productRoute.ts"));
const {
  buildProductIndex,
  isProductPath,
  lookupProductPath,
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
const UK = [
  row({
    category: "tobacco",
    brand: "darkside",
    compositeId: "443-cola",
    odId: 443
  }),
  row({
    category: "coal",
    type: "kokosove",
    brand: "crown",
    compositeId: "600-coco",
    odId: 600
  }),
  row({
    category: "hookah",
    brand: "alpha",
    compositeId: "legacy-zeus",
    odId: 700
  }),
  row({
    category: "coal",
    brand: "crown",
    compositeId: "800-no-type",
    odId: 800
  })
];
const RU = [{ attributes: { compositeId: "600-coco" } }];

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

test("the index maps published products by compositeId and by number", () => {
  const uk = buildProductIndex(UK, UK);
  assert.deepEqual(lookupProductPath(uk, "443-cola"), TOBACCO);
  assert.deepEqual(lookupProductPath(uk, "443-old-name"), TOBACCO);
  assert.deepEqual(lookupProductPath(uk, "443"), TOBACCO);
  assert.deepEqual(lookupProductPath(uk, "0600-x"), COAL);
  assert.equal(lookupProductPath(uk, "999-missing"), undefined);
  assert.equal(lookupProductPath(uk, "no-number"), undefined);
  // A compositeId that does not start with its own number is still matched exactly.
  assert.deepEqual(lookupProductPath(uk, "legacy-zeus"), [
    "hookah",
    "alpha",
    "legacy-zeus"
  ]);
  assert.deepEqual(lookupProductPath(uk, "700-old"), [
    "hookah",
    "alpha",
    "legacy-zeus"
  ]);
  assert.equal(lookupProductPath(uk, "800-no-type"), undefined);
  assert.equal(uk.byCompositeId.size, 3);

  const ru = buildProductIndex(UK, RU);
  assert.deepEqual(lookupProductPath(ru, "600-old"), COAL);
  assert.equal(lookupProductPath(ru, "443-cola"), undefined);
  assert.equal(lookupProductPath(ru, "443-old"), undefined);
});

test("index rows without an integer odId are not reachable by number", () => {
  const rows = [
    row({ category: "tobacco", brand: "a", compositeId: "11-x", odId: null }),
    row({ category: "tobacco", brand: "a", compositeId: "12-x", odId: "12" }),
    row({ category: "tobacco", brand: "a", compositeId: "13-x", odId: 13.5 }),
    row({ category: "tobacco", brand: "a", compositeId: "14-x" })
  ];
  const index = buildProductIndex(rows, rows);
  assert.equal(index.byOdId.size, 0);
  for (const id of ["11-old", "12-old", "13-old", "14-old", "13"]) {
    assert.equal(lookupProductPath(index, id), undefined, id);
  }
  assert.deepEqual(lookupProductPath(index, "12-x"), ["tobacco", "a", "12-x"]);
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

const setUpLookup = () => {
  const loads = [];
  const versionReads = [];
  let version = "v1";
  const lookup = createLoader({
    "@/lib/server": {
      cachedCatalog: async (key, load) => {
        assert.deepEqual(key, ["product-index-version"]);
        assert.equal(typeof (await load()), "string");
        versionReads.push(version);
        return version;
      }
    },
    "@/lib/catalogProducts": {
      loadCatalogProducts: async () => {
        loads.push(version);
        if (version === "down") throw new Error("Strapi is down");
        await hooks.duringLoad?.();
        return { uk: UK, ru: RU };
      }
    }
  })(join(src, "lib/productRoute.ts"));
  const hooks = {};
  return {
    loads,
    versionReads,
    hooks,
    setVersion: (next) => {
      version = next;
    },
    findProductPath: lookup.findProductPath
  };
};

test("the path lookup keeps the index in memory until the catalog tag drops", async () => {
  const { loads, versionReads, setVersion, findProductPath } = setUpLookup();
  const [first, second] = await Promise.all([
    findProductPath("uk", "443-old"),
    findProductPath("ru", "600-old")
  ]);
  assert.deepEqual(first, TOBACCO);
  assert.deepEqual(second, COAL);
  assert.equal(await findProductPath("ru", "443-cola"), undefined);
  assert.equal(await findProductPath("uk", "999-missing"), undefined);
  assert.deepEqual(loads, ["v1"]);
  assert.equal(versionReads.length, 8);

  for (const segment of ["abc", "2147483648-x", `1-${"a".repeat(300)}`]) {
    assert.equal(await findProductPath("uk", segment), undefined);
  }
  assert.equal(versionReads.length, 8);

  setVersion("v2");
  assert.deepEqual(await findProductPath("uk", "443-cola"), TOBACCO);
  assert.deepEqual(await findProductPath("uk", "600-coco"), COAL);
  assert.deepEqual(loads, ["v1", "v2"]);
});

test("a failed index build is retried on the next lookup", async () => {
  const { loads, setVersion, findProductPath } = setUpLookup();
  setVersion("down");
  await assert.rejects(findProductPath("uk", "443-old"), /Strapi is down/);
  await assert.rejects(findProductPath("uk", "443-old"), /Strapi is down/);
  setVersion("v3");
  assert.deepEqual(await findProductPath("uk", "443-old"), TOBACCO);
  assert.deepEqual(loads, ["down", "down", "v3"]);
});

test("an index built while the catalog changed is thrown away", async () => {
  const { loads, hooks, setVersion, findProductPath } = setUpLookup();
  hooks.duringLoad = () => {
    hooks.duringLoad = undefined;
    setVersion("v2");
  };
  assert.equal(await findProductPath("uk", "443-old"), undefined);
  assert.deepEqual(await findProductPath("uk", "443-old"), TOBACCO);
  assert.deepEqual(loads, ["v1", "v2"]);
  assert.deepEqual(await findProductPath("uk", "443-old"), TOBACCO);
  assert.deepEqual(loads, ["v1", "v2"]);
});

test("a lookup with a newer token never joins a rebuild started under an older one", async () => {
  const { loads, hooks, setVersion, findProductPath } = setUpLookup();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  hooks.duringLoad = () => {
    hooks.duringLoad = undefined;
    return gate;
  };
  const older = findProductPath("uk", "443-old");
  await new Promise((resolve) => setImmediate(resolve));
  setVersion("v2");
  const newer = findProductPath("uk", "443-old");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(loads, ["v1", "v2"]);
  release();
  assert.equal(await older, undefined);
  assert.deepEqual(await newer, TOBACCO);
  assert.deepEqual(await findProductPath("ru", "600-old"), COAL);
  assert.deepEqual(loads, ["v1", "v2"]);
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
