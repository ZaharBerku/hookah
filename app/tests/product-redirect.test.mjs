import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const { NextRequest } = appRequire("next/server");

const route = createLoader({})(join(src, "utils/seo/productRoute.ts"));
const {
  parseOdId,
  parseProductUrl,
  pickProductPath,
  productRedirectPath,
  productUrl,
  productPathApiUrl
} = route;

const TOBACCO = ["tobacco", "darkside", "443-cola"];
const COAL = ["coal", "kokosove", "crown", "600-coco"];

const relation = (attributes) => ({ data: { attributes } });
const row = ({ category, type, brand, compositeId }) => ({
  attributes: {
    compositeId,
    category: relation({ name: category }),
    type: type ? relation({ slugType: type }) : { data: null },
    brand: relation({ slug: brand })
  }
});

test("the product number is the leading integer of the last URL segment", () => {
  for (const [segment, odId] of [
    ["443-product-391", 443],
    ["443", 443],
    ["0443-old-name", 443],
    ["2147483647-max", 2147483647]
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
    ""
  ]) {
    assert.equal(parseOdId(segment), undefined, segment);
  }
});

test("only product-shaped URLs of a known locale are parsed", () => {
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
    "/uk/coal/crown/600-coco",
    "/uk/accessory/chasha/oblako",
    "/uk/cola/kokosove/crown/600-coco",
    "/en/tobacco/darkside/443-cola",
    "/uk/tobacco//443-cola",
    "/uk/search/x/y",
    "/uk/cart/checkout"
  ]) {
    assert.equal(parseProductUrl(pathname), undefined, pathname);
  }
});

test("the lookup by compositeId wins over the lookup by number", () => {
  const other = ["hookah", "alpha", "443-other"];
  assert.deepEqual(
    pickProductPath({ compositeId: "443-cola", found: TOBACCO, byOdId: other }),
    TOBACCO
  );
  assert.deepEqual(
    pickProductPath({ compositeId: "443-old", byOdId: TOBACCO }),
    TOBACCO
  );
  assert.equal(pickProductPath({ compositeId: "443-old" }), undefined);
  // The number lookup pointing at the requested id itself must not become a redirect target.
  assert.equal(
    pickProductPath({ compositeId: "443-cola", byOdId: TOBACCO }),
    undefined
  );
});

test("a redirect is due only when the canonical path differs", () => {
  const requested = (path) => ({ locale: "uk", path });
  assert.equal(productRedirectPath(requested(TOBACCO), TOBACCO), undefined);
  assert.equal(productRedirectPath(requested(TOBACCO), null), undefined);
  assert.equal(productRedirectPath(requested(TOBACCO), undefined), undefined);
  assert.equal(productRedirectPath(requested(TOBACCO), []), undefined);
  assert.equal(
    productRedirectPath(requested(["tobacco", "darkside", "443-old"]), TOBACCO),
    "/uk/tobacco/darkside/443-cola"
  );
  assert.equal(
    productRedirectPath(requested(["tobacco", "wrong", "443-cola"]), TOBACCO),
    "/uk/tobacco/darkside/443-cola"
  );
  assert.equal(
    productRedirectPath(
      { locale: "ru", path: ["hookah", "alpha", "600-coco"] },
      COAL
    ),
    "/ru/coal/kokosove/crown/600-coco"
  );
  assert.equal(
    productRedirectPath(
      { locale: "ru", path: ["coal", "x", "crown", "600-coco"] },
      COAL
    ),
    "/ru/coal/kokosove/crown/600-coco"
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

const setUpLookup = (answer) => {
  const calls = [];
  const lookup = createLoader({
    "@/lib/server": {
      cachedQuery: async ({ query, variables }) => {
        calls.push({ query, variables });
        return { data: { products: { data: answer(variables) } } };
      }
    }
  })(join(src, "lib/productRoute.ts"));
  return { calls, findProductPath: lookup.findProductPath };
};

test("the path lookup asks by compositeId first and by number only when that misses", async () => {
  const products = [
    row({ category: "tobacco", brand: "darkside", compositeId: "443-cola" }),
    row({
      category: "coal",
      type: "kokosove",
      brand: "crown",
      compositeId: "600-coco"
    })
  ];
  const { calls, findProductPath } = setUpLookup(({ filters }) =>
    products.filter(
      ({ attributes }) =>
        attributes.compositeId === filters.compositeId?.eq ||
        Number(attributes.compositeId.split("-")[0]) === filters.odId?.eq
    )
  );

  assert.deepEqual(await findProductPath("uk", "443-cola"), TOBACCO);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].variables, {
    locale: "uk",
    filters: { compositeId: { eq: "443-cola" } }
  });

  calls.length = 0;
  assert.deepEqual(await findProductPath("ru", "600-old-name"), COAL);
  assert.deepEqual(
    calls.map(({ variables }) => variables),
    [
      { locale: "ru", filters: { compositeId: { eq: "600-old-name" } } },
      { locale: "ru", filters: { odId: { eq: 600 } } }
    ]
  );

  calls.length = 0;
  assert.equal(await findProductPath("uk", "no-number"), undefined);
  assert.equal(calls.length, 1);
  assert.equal(await findProductPath("uk", "999-missing"), undefined);
});

test("a product without a complete path has no canonical URL", async () => {
  const { findProductPath } = setUpLookup(() => [
    row({ category: "coal", brand: "crown", compositeId: "600-coco" })
  ]);
  assert.equal(await findProductPath("uk", "600-coco"), undefined);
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
  for (const path of [
    "/uk/tobacco/darkside/443-old-name",
    "/uk/tobacco/wrong-brand/443-cola",
    "/uk/hookah/alpha/443-cola",
    "/uk/tobacco/darkside/443?page=2&sort=price"
  ]) {
    const response = await request(path, {
      headers: { "sec-fetch-dest": "document" }
    });
    assert.equal(response.status, 308, path);
    assert.equal(
      response.headers.get("location"),
      "https://store.example/uk/tobacco/darkside/443-cola",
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
});

test("the canonical URL and unknown products pass through to the page", async (t) => {
  const { request } = setUpMiddleware(t, (url) =>
    Response.json({ path: url.endsWith("/443-cola") ? TOBACCO : null })
  );
  assert.equal(await request("/uk/tobacco/darkside/443-cola"), undefined);
  assert.equal(await request("/uk/tobacco/darkside/999-missing"), undefined);
});

test("the lookup runs only for document requests to product URLs", async (t) => {
  const { calls, request } = setUpMiddleware(t, () =>
    Response.json({ path: TOBACCO })
  );
  for (const path of ["/uk", "/uk/tobacco", "/uk/tobacco/darkside"]) {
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

  const response = await request("/uk/tobacco/darkside/443-old", {
    headers: { cookie: "_vercel_jwt=abc" }
  });
  assert.equal(response.status, 308);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.headers.cookie, "_vercel_jwt=abc");
  assert.ok(calls[0].init.signal instanceof AbortSignal);
});

test("a failed lookup lets the request through instead of failing it", async (t) => {
  for (const answer of [
    () => {
      throw new TypeError("fetch failed");
    },
    () => new Response("down", { status: 500 }),
    () => new Response("not json", { status: 200 }),
    () => Response.json({ path: "tobacco/darkside/443-cola" })
  ]) {
    const { request } = setUpMiddleware(t, answer);
    assert.equal(await request("/uk/tobacco/darkside/443-old"), undefined);
  }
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
