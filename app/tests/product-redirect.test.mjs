import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";

import {
  createCatalogState,
  createIncrementalCache
} from "./support/catalog-state.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

globalThis.AsyncLocalStorage ??= AsyncLocalStorage;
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

const { GET_PRODUCT_ROUTE_QUERY } = createLoader({})(
  join(src, "query/productRoute.ts")
);

const RETIRED = "621-kalyan-karma-3-0-clear-walnut";
const LEGACY = ["hookah", "ember", "808"];
const routeOf = (compositeId, number, path) => ({ compositeId, number, path });
const COLA = routeOf("443-cola", 443, TOBACCO);
const COCO = routeOf("600-coco", 600, COAL);
const PRESENT = routeOf("808-present", 808, ["coal", "x", "y", "808-present"]);
const OLD_808 = routeOf("808", 809, LEGACY);
const previousCache = globalThis.__incrementalCache;
after(() => {
  globalThis.__incrementalCache = previousCache;
});

const gate = () => {
  let open;
  const opened = new Promise((resolve) => {
    open = resolve;
  });
  return { opened, open };
};

// Answers are stored after the caller has its result.
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

const setUpRoute = ({ answer } = {}) => {
  const routes = { uk: [COLA, COCO, PRESENT, OLD_808], ru: [COCO] };
  const lookup = (locale, id) => ({
    exact: routes[locale].find((route) => route.compositeId === id) ?? null,
    byNumber:
      routes[locale].find((route) => route.number === parseOdId(id)) ?? null
  });
  const state = createCatalogState();
  const cache = createIncrementalCache();
  globalThis.__incrementalCache = cache;
  const calls = [];
  const stateCalls = [];
  const hooks = {};
  const route = createLoader({
    "@/lib/catalogState": {
      ...createLoader({})(join(src, "lib/catalogState.ts")),
      CACHE_ONE_YEAR: 31_536_000,
      catalogKeyPrefix: () => [],
      catalogNow: () => Date.now(),
      snapshotOf: (current) => [
        current.revision,
        Date.parse(current.publishedAt)
      ],
      currentCatalogState: async (_cache, options) => {
        stateCalls.push(options);
        return { state: state.get(), confirmed: hooks.confirmed ?? true };
      }
    },
    "@/lib/server": {
      fetchCatalogData: async (query, variables, signal) => {
        if (query.definitions[0].name?.value === "GetRetiredBrandTotal") {
          const total = await hooks.brandTotal(variables);
          return { brand: { meta: { pagination: { total } } } };
        }
        assert.equal(query, GET_PRODUCT_ROUTE_QUERY);
        assert.ok(signal instanceof AbortSignal);
        calls.push(variables);
        const result = structuredClone(
          (answer ?? lookup)(variables.locale, variables.compositeId)
        );
        await hooks.answer?.(variables);
        return { productRoute: result };
      }
    }
  })(join(src, "lib/productRoute.ts"));
  const stored = (kind) =>
    [...cache.entries.keys()]
      .map((key) => JSON.parse(key))
      .filter((key) => key[1] === kind)
      .map((key) => key.slice(2));
  return {
    calls,
    cache,
    hooks,
    routes,
    state,
    stored,
    stateCalls,
    findProductPath: route.findProductPath,
    findProductRoute: route.findProductRoute
  };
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
    assert.equal(cache.entries.size, 0);
  }
});

test("exact and confirmed historical addresses are cached by locale", async () => {
  const { calls, cache, findProductPath } = setUpRoute();
  assert.deepEqual(await findProductPath("ru", "600-coco"), COAL);
  assert.deepEqual(await findProductPath("uk", "600-coco"), COAL);
  assert.deepEqual(await findProductPath("uk", "808"), LEGACY);
  await settle();
  const before = calls.length;
  assert.deepEqual(await findProductPath("ru", "600-coco"), COAL);
  assert.deepEqual(await findProductPath("uk", "600-coco"), COAL);
  assert.deepEqual(await findProductPath("uk", "808"), LEGACY);
  assert.equal(calls.length, before);
  const afterHits = cache.entries.size;
  for (const id of ["123456-x", "123457-x"]) {
    assert.equal(await findProductPath("uk", id), undefined);
  }
  await settle();
  assert.equal(cache.entries.size, afterHits);
  assert.equal(calls.length, before + 2);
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
  assert.equal(calls.length, 1);
});

test("a failed lookup is reported, never cached, and retried next time", async () => {
  const { calls, cache, hooks, findProductPath } = setUpRoute();
  hooks.answer = () => {
    throw new Error("Strapi is down");
  };
  await assert.rejects(findProductPath("uk", "443-cola"), /Strapi is down/);
  await assert.rejects(findProductPath("ru", "600-coco"), /Strapi is down/);
  assert.equal(cache.entries.size, 0);
  hooks.answer = undefined;
  assert.deepEqual(await findProductPath("uk", "443-cola"), TOBACCO);
  assert.deepEqual(await findProductPath("ru", "600-coco"), COAL);
  assert.equal(calls.length, 4);
  await settle();
  assert.equal(cache.entries.size, 2);
});

test("a slow Strapi answer fails the lookup instead of holding it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { cache, hooks, findProductPath } = setUpRoute();
  hooks.answer = () => new Promise(() => {});
  const pending = findProductPath("uk", "443-cola");
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(5_000);
  await assert.rejects(pending, /did not answer the product route lookup/);
  assert.equal(cache.entries.size, 0);
});

test("a lookup started before a withdrawal cannot bring the withdrawn path back", async () => {
  const world = setUpRoute();
  const held = gate();
  world.hooks.answer = () => held.opened;
  const early = world.findProductPath("uk", "443-cola");
  await settle();
  world.hooks.answer = undefined;
  world.routes.uk = world.routes.uk.filter(
    (route) => route.compositeId !== "443-cola"
  );
  world.state.publish({
    products: [{ odId: 443, compositeId: "443-cola" }],
    withdraw: ["uk:443-cola"]
  });
  assert.equal(await world.findProductPath("uk", "443-cola"), undefined);
  held.open();
  assert.deepEqual(await early, TOBACCO);
  await settle();
  for (let read = 0; read < 3; read++) {
    assert.equal(await world.findProductPath("uk", "443-cola"), undefined);
  }
  assert.deepEqual(world.stored("product-path"), [["uk", "443-cola"]]);
});

test("a confirmed removal or rename replaces the stored answer at the next publication", async () => {
  const world = setUpRoute();
  assert.deepEqual(await world.findProductPath("uk", "443-cola"), TOBACCO);
  assert.deepEqual(await world.findProductPath("uk", "600-coco"), COAL);
  await settle();
  world.routes.uk = [
    routeOf("600-coconut", 600, ["coal", "kokosove", "crown", "600-coconut"])
  ];
  world.state.publish({
    products: [
      { odId: 443, compositeId: "443-cola" },
      { odId: 600, compositeId: "600-coco" }
    ],
    withdraw: ["uk:443-cola", "uk:600-coco"]
  });
  const before = world.calls.length;
  assert.equal(await world.findProductPath("uk", "443-cola"), undefined);
  assert.deepEqual(await world.findProductPath("uk", "600-coco"), [
    "coal",
    "kokosove",
    "crown",
    "600-coconut"
  ]);
  await settle();
  assert.equal(await world.findProductPath("uk", "443-cola"), undefined);
  assert.deepEqual(await world.findProductPath("uk", "600-coco"), [
    "coal",
    "kokosove",
    "crown",
    "600-coconut"
  ]);
  assert.equal(world.calls.length, before + 2);
  assert.deepEqual(world.stored("product-path"), [
    ["uk", "443-cola"],
    ["uk", "600-coco"]
  ]);
});

test("a withdrawal outlives eviction of its stored answers: no old path while the source fails", async () => {
  const world = setUpRoute();
  assert.deepEqual(await world.findProductPath("uk", "443-cola"), TOBACCO);
  assert.deepEqual(await world.findProductPath("uk", "443-old"), TOBACCO);
  await settle();
  world.routes.uk = world.routes.uk.filter(
    (route) => route.compositeId !== "443-cola"
  );
  world.state.publish({
    products: [{ odId: 443, compositeId: "443-cola" }],
    withdraw: ["uk:443-cola"]
  });
  assert.equal(await world.findProductPath("uk", "443-cola"), undefined);
  await settle();
  const segmentOf = (key) => {
    try {
      return JSON.parse(world.cache.entries.get(key).value.data.body).value
        .segment;
    } catch {
      return undefined;
    }
  };
  world.cache.evict((key) => segmentOf(key) === "443-cola");
  assert.deepEqual(world.stored("product-path"), []);
  world.hooks.answer = () => {
    throw new Error("Strapi is down");
  };
  await assert.rejects(
    world.findProductPath("uk", "443-cola"),
    /Strapi is down/
  );
  await assert.rejects(
    world.findProductPath("uk", "443-old"),
    /Strapi is down/
  );
  world.hooks.answer = undefined;
  assert.equal(await world.findProductPath("uk", "443-old"), undefined);
});

test("a visited legacy URL keeps its redirect without Strapi, and arbitrary suffixes store at most eight entries", async () => {
  const world = setUpRoute();
  assert.deepEqual(await world.findProductPath("uk", "443-old"), TOBACCO);
  await settle();
  world.hooks.answer = () => {
    throw new Error("Strapi is down");
  };
  const calls = world.calls.length;
  assert.deepEqual(await world.findProductPath("uk", "443-old"), TOBACCO);
  assert.equal(world.calls.length, calls);
  for (const id of ["443-another-old-name", "443", "444-old"]) {
    await assert.rejects(world.findProductPath("uk", id), /Strapi is down/);
  }
  world.hooks.answer = undefined;
  assert.deepEqual(await world.findProductPath("uk", "443"), TOBACCO);
  await settle();
  const aliases = Array.from(
    { length: 20 },
    (_, index) => `443-prior-${index}`
  );
  for (const path of await Promise.all(
    aliases.map((id) => world.findProductPath("uk", id))
  )) {
    assert.deepEqual(path, TOBACCO);
  }
  await settle();
  assert.equal(world.stored("product-alias").length, 8);
  assert.deepEqual(world.stored("product-path"), []);
  const before = world.calls.length;
  assert.deepEqual(await world.findProductPath("uk", "443"), TOBACCO);
  assert.equal(world.calls.length, before);
});

test("a visited legacy URL is answered at once while Strapi hangs", async () => {
  const world = setUpRoute();
  assert.deepEqual(await world.findProductPath("uk", "443-old"), TOBACCO);
  await settle();
  world.state.publish({ products: [{ odId: 443 }] });
  const held = gate();
  world.hooks.answer = () => held.opened;
  const started = performance.now();
  assert.deepEqual(await world.findProductPath("uk", "443-old"), TOBACCO);
  assert.ok(performance.now() - started < 200);
  const controller = new AbortController();
  const unseen = world.findProductPath("uk", "443-unseen", controller.signal);
  controller.abort();
  await assert.rejects(unseen, { name: "AbortError" });
  held.open();
  world.hooks.answer = undefined;
});

test("an all-digit id that is a product's exact compositeId wins over the number", async () => {
  const world = setUpRoute();
  assert.deepEqual(await world.findProductPath("uk", "808"), [
    "hookah",
    "ember",
    "808"
  ]);
  assert.deepEqual(await world.findProductPath("uk", "808-old"), PRESENT.path);
  await settle();
  world.hooks.answer = () => {
    throw new Error("Strapi is down");
  };
  assert.deepEqual(await world.findProductPath("uk", "808"), [
    "hookah",
    "ember",
    "808"
  ]);
  assert.deepEqual(await world.findProductPath("uk", "808-old"), PRESENT.path);
  assert.deepEqual(world.stored("product-path"), [["uk", "808"]]);
  assert.equal(world.stored("product-alias").length, 1);
});

test("a warmed historical address cannot redirect a different exact product during a source outage", async () => {
  const world = setUpRoute();
  assert.deepEqual(await world.findProductPath("uk", "808-old"), PRESENT.path);
  await settle();
  world.hooks.answer = () => {
    throw new Error("Source temporarily unavailable");
  };
  await assert.rejects(
    world.findProductPath("uk", "808"),
    /temporarily unavailable/
  );
  assert.deepEqual(await world.findProductPath("uk", "808-old"), PRESENT.path);
  world.hooks.answer = undefined;
  assert.deepEqual(await world.findProductPath("uk", "808"), LEGACY);
});

test("a stored-only lookup answers from stored data and never asks Strapi", async () => {
  const world = setUpRoute();
  const storedOnly = (id) =>
    world.findProductRoute("uk", id, { storedOnly: true, fresh: true });
  await assert.rejects(storedOnly("443-old"), {
    name: "CatalogStoredMissError"
  });
  await assert.rejects(storedOnly("443-cola"), {
    name: "CatalogStoredMissError"
  });
  assert.deepEqual(world.calls, []);
  assert.ok(world.stateCalls.length > 0);
  for (const options of world.stateCalls) {
    assert.equal(options.offline, true);
    assert.equal(options.authoritative, false);
  }

  assert.deepEqual(await world.findProductPath("uk", "443-old"), TOBACCO);
  assert.deepEqual(await world.findProductPath("uk", "443-cola"), TOBACCO);
  await settle();
  const before = world.calls.length;
  assert.deepEqual(await storedOnly("443-old"), {
    path: TOBACCO,
    current: true
  });
  assert.deepEqual(await storedOnly("443-cola"), {
    path: TOBACCO,
    current: true
  });

  world.routes.uk = world.routes.uk.filter(
    (route) => route.compositeId !== "443-cola"
  );
  world.state.publish({
    products: [{ odId: 443, compositeId: "443-cola" }],
    withdraw: ["uk:443-cola"]
  });
  await assert.rejects(storedOnly("443-cola"), {
    name: "CatalogStoredMissError"
  });
  assert.equal(world.calls.length, before);

  assert.equal(await world.findProductPath("uk", "443-cola"), undefined);
  await settle();
  const loaded = world.calls.length;
  assert.deepEqual(await storedOnly("443-cola"), {
    path: undefined,
    current: true
  });
  assert.equal(world.calls.length, loaded);
});

test("a stored-only lookup gives the previous answer as not current while a newer one is unloaded", async () => {
  const world = setUpRoute();
  assert.deepEqual(await world.findProductPath("uk", "443-old"), TOBACCO);
  await settle();
  world.state.publish({ products: [{ odId: 443, compositeId: "443-cola" }] });
  const before = world.calls.length;
  assert.deepEqual(
    await world.findProductRoute("uk", "443-old", { storedOnly: true }),
    { path: TOBACCO, current: false }
  );
  await settle();
  assert.equal(world.calls.length, before);
});

test("the route lookup uses one segment without stock filters, lists or the sitemap", () => {
  for (const file of ["lib/productRoute.ts", "lib/productRouteSource.ts"]) {
    const source = readFileSync(join(src, file), "utf8");
    assert.doesNotMatch(source, /catalogProducts|SITEMAP|loadCatalog/, file);
  }
  const query = print(GET_PRODUCT_ROUTE_QUERY);
  assert.match(
    query,
    /productRoute\(locale: \$locale, compositeId: \$compositeId\)/
  );
  assert.doesNotMatch(query, /products|filters|numberOf|pagination|\$page\b/);
});

test("the path endpoint answers JSON for known locales only", async () => {
  const asked = [];
  const handler = createLoader({
    "@/lib/productRoute": {
      findProductRoute: async (locale, compositeId, { signal, fresh }) => {
        assert.ok(signal instanceof AbortSignal);
        asked.push([locale, compositeId, fresh]);
        return compositeId === "443-old"
          ? { path: TOBACCO, current: true }
          : { path: undefined, current: compositeId !== "2-outdated" };
      }
    }
  })(join(src, "app/api/product-path/[locale]/[compositeId]/route.ts"));
  assert.equal(handler.dynamic, "force-dynamic");

  const call = (locale, compositeId, query = "") =>
    handler.GET(new Request(`https://x.example/${query}`), {
      params: { locale, compositeId }
    });
  let response = await call("uk", "443-old");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { path: TOBACCO, current: true });
  response = await call("ru", "1-none");
  assert.deepEqual(await response.json(), { path: null, current: true });
  response = await call("ru", "2-outdated", "?fresh=1");
  assert.deepEqual(await response.json(), { path: null, current: false });
  response = await call("en", "443-old");
  assert.equal(response.status, 404);
  assert.deepEqual(asked, [
    ["uk", "443-old", false],
    ["ru", "1-none", false],
    ["ru", "2-outdated", true]
  ]);
});

test("a stored-only path request answers 204 on a miss or failure, without logging", async (t) => {
  const logged = [];
  const originalError = console.error;
  console.error = (...args) => logged.push(args);
  t.after(() => {
    console.error = originalError;
  });
  const asked = [];
  const handler = createLoader({
    "@/lib/productRoute": {
      findProductRoute: async (locale, compositeId, options) => {
        asked.push([compositeId, options.storedOnly, options.fresh]);
        if (compositeId === "443-old") return { path: TOBACCO, current: true };
        throw new Error("No stored catalog answer");
      }
    }
  })(join(src, "app/api/product-path/[locale]/[compositeId]/route.ts"));
  const call = (compositeId) =>
    handler.GET(new Request("https://x.example/?stored=1"), {
      params: { locale: "uk", compositeId }
    });
  let response = await call("443-old");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { path: TOBACCO, current: true });
  response = await call("1-miss");
  assert.equal(response.status, 204);
  assert.match(response.headers.get("cache-control"), /no-store/);
  assert.deepEqual(asked, [
    ["443-old", true, false],
    ["1-miss", true, false]
  ]);
  assert.deepEqual(logged, []);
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
      findProductRoute: async (_locale, compositeId) => {
        throw new Error("Upstream lookup failed for " + compositeId);
      }
    }
  })(join(src, "app/api/product-path/[locale]/[compositeId]/route.ts"));
  const response = await handler.GET(new Request("https://x.example"), {
    params: { locale: "uk", compositeId: "443-secret-probe" }
  });
  assert.equal(response.status, 503);
  assert.match(response.headers.get("cache-control"), /no-store/);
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

const retiredFixture = (t) => {
  const world = setUpRoute();
  const totals = [];
  world.hooks.brandTotal = (variables) => {
    totals.push(variables);
    return 49;
  };
  const { GET } = createLoader({ "@/lib/productRoute": world })(
    join(src, "app/api/product-path/[locale]/[compositeId]/route.ts")
  );
  const middleware = setUpMiddleware(t, (url) => {
    const [locale, compositeId] = new URL(url).pathname.split("/").slice(-2);
    return GET(new Request(url), { params: { locale, compositeId } });
  });
  return { ...middleware, world, totals };
};

test("only the historical product path permanently redirects to its live brand", async (t) => {
  const { request, totals, world } = retiredFixture(t);
  const checkHead = async (path, status) => {
    const reads = world.calls.length;
    const head = await request(path, { method: "HEAD" });
    assert.equal(head.status, status, path);
    assert.equal(head.headers.get("location"), null);
    assert.equal(head.body, null);
    assert.equal(world.calls.length, reads);
    assert.equal(world.stateCalls.at(-1).offline, true);
    assert.equal(world.stateCalls.at(-1).authoritative, false);
  };
  for (const locale of ["uk", "ru"]) {
    const path = `/${locale}/hookah/karma/${RETIRED}`;
    await checkHead(path, 200);
    const response = await request(path);
    assert.equal(response?.status, 301, path);
    assert.equal(
      response.headers.get("location"),
      `https://store.example/${locale}/hookah/karma`
    );
    assert.match(response.headers.get("cache-control"), /no-store/);
    assert.ok(world.stateCalls.at(-1).authoritative);
    assert.deepEqual(totals.at(-1), {
      locale,
      brand: {
        category: { name: { eq: "hookah" } },
        brand: { slug: { eq: "karma" } }
      }
    });
    await checkHead(path, 200);
    await checkHead(`/${locale}/hookah/other/${RETIRED}`, 404);
    await checkHead(`/${locale}/tobacco/swipe/${RETIRED}`, 404);
    assert.deepEqual(
      await world.findProductRoute(locale, RETIRED, {
        storedOnly: true,
        fresh: true,
        verifyRetirement: true
      }),
      { path: undefined, current: true }
    );
    assert.equal(world.stateCalls.at(-1).offline, true);
    assert.equal(world.stateCalls.at(-1).authoritative, false);
    for (const other of [
      path + "-unknown",
      `/${locale}/hookah/karma/621`,
      `/${locale}/hookah/other/${RETIRED}`,
      `/${locale}/tobacco/karma/${RETIRED}`,
      `/${locale}/hookah/karma/777-missing`
    ]) {
      assert.equal(await request(other), undefined, other);
    }
    assert.equal(
      await request(path, { headers: { "sec-fetch-dest": "empty" } }),
      undefined
    );
  }
  assert.equal(totals.length, 2);
});

test("only a historical GET waits for slow retirement confirmation", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const slow = gate();
  const { calls, request } = setUpMiddleware(t, async () => {
    await slow.opened;
    return Response.json({ path: null, current: true, retired: true });
  });
  const path = `/ru/hookah/karma/${RETIRED}`;
  const exact = request(path);
  const ordinary = request("/ru/hookah/karma/626-old");
  const wrongBrand = request(`/ru/hookah/other/${RETIRED}`);
  const head = request(path, { method: "HEAD" });
  t.mock.timers.tick(1_600);
  slow.open();
  const response = await exact;
  assert.equal(response?.status, 301);
  assert.equal(
    response.headers.get("location"),
    "https://store.example/ru/hookah/karma"
  );
  assert.equal(await ordinary, undefined);
  assert.equal(await wrongBrand, undefined);
  assert.equal((await head).status, 200);
  assert.deepEqual(
    calls.map(({ init }) => init.signal.aborted),
    [false, true, true, true]
  );
});

test("a historical GET gives up without redirecting when verification stalls", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { calls, request } = setUpMiddleware(t, () => new Promise(() => {}));
  const pending = request(`/uk/hookah/karma/${RETIRED}`);
  t.mock.timers.tick(5_000);
  assert.equal(await pending, undefined);
  assert.equal(calls[0].init.signal.aborted, true);
});

test("a restored route takes priority and a move follows the current product", async (t) => {
  const { request, world, totals } = retiredFixture(t);
  const path = `/uk/hookah/karma/${RETIRED}`;
  assert.equal((await request(path))?.status, 301);
  world.routes.uk.push(routeOf(RETIRED, 621, ["hookah", "karma", RETIRED]));
  world.state.publish({ products: [{ odId: 621, compositeId: RETIRED }] });
  assert.equal(await request(path), undefined);
  const alias = await request(`/uk/hookah/other/${RETIRED}`);
  assert.equal(alias.status, 308);
  assert.equal(alias.headers.get("location"), "https://store.example" + path);
  assert.equal(world.stateCalls.at(-1).brief, true);
  world.routes.uk = [routeOf("621-new", 621, ["hookah", "karma", "621-new"])];
  world.state.publish({
    products: [{ odId: 621, compositeId: RETIRED }],
    withdraw: [`uk:${RETIRED}`]
  });
  const moved = await request(path + "?utm_medium=old");
  assert.equal(moved?.status, 308);
  assert.equal(
    moved.headers.get("location"),
    "https://store.example/uk/hookah/karma/621-new?utm_medium=old"
  );
  await settle();
  const head = await request(path + "?utm_medium=old", { method: "HEAD" });
  assert.equal(head.status, 308);
  assert.equal(head.headers.get("location"), moved.headers.get("location"));
  assert.equal(totals.length, 1);
});

test("a stale absence, failed lookup or empty brand never redirects a retired path", async (t) => {
  const path = `/ru/hookah/karma/${RETIRED}`;
  const { request, world } = retiredFixture(t);
  world.hooks.answer = () => {
    throw new Error("offline");
  };
  assert.equal(await request(path), undefined);
  world.hooks.answer = undefined;
  world.hooks.confirmed = false;
  assert.equal(await request(path), undefined);
  world.hooks.confirmed = true;
  for (const total of [0, null, "49", -1]) {
    world.state.publish({ products: [{ odId: 626 }] });
    world.hooks.brandTotal = () => total;
    assert.equal(await request(path), undefined);
  }
  world.state.publish({ products: [{ odId: 626 }] });
  world.hooks.brandTotal = () => {
    throw new Error("offline");
  };
  assert.equal(await request(path), undefined);
});

test("a retirement outside a render still checks the publication after the count", async (t) => {
  const path = `/uk/hookah/karma/${RETIRED}`;
  const { request, world } = retiredFixture(t);
  world.hooks.brandTotal = () => {
    world.state.set({ ...world.state.get(), epoch: "replaced" });
    return 49;
  };
  assert.equal(await request(path), undefined);
  world.state.publish({ products: [{ odId: 626 }] });
  world.hooks.brandTotal = () => {
    world.hooks.confirmed = false;
    return 49;
  };
  assert.equal(await request(path), undefined);
});

test("a missing or malformed answer cannot establish retirement", async (t) => {
  const path = `/uk/hookah/karma/${RETIRED}`;
  for (const data of [
    { path: null, current: true },
    { path: null, current: false, retired: true },
    { current: true, retired: true },
    {
      path: ["hookah", "//other.example", "621-new"],
      current: true,
      retired: true
    }
  ]) {
    const { request } = setUpMiddleware(t, () => Response.json(data));
    assert.equal(await request(path), undefined);
  }
});

test("an outdated product URL is redirected permanently to the canonical one", async (t) => {
  const { calls, request } = setUpMiddleware(t, () =>
    Response.json({ path: TOBACCO, current: true })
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
      "https://store.example/api/product-path/uk/443-old-name?fresh=1",
      "https://store.example/api/product-path/uk/443-cola",
      "https://store.example/api/product-path/uk/443-cola?fresh=1",
      "https://store.example/api/product-path/uk/443-cola",
      "https://store.example/api/product-path/uk/443-cola?fresh=1",
      "https://store.example/api/product-path/uk/443",
      "https://store.example/api/product-path/uk/443?fresh=1"
    ]
  );
  for (const { init } of calls) {
    assert.equal(init.redirect, "manual");
    assert.ok(init.signal instanceof AbortSignal);
  }
});

test("a path answered from before a publication redirects only temporarily, without a second lookup", async (t) => {
  for (const answer of [{ path: TOBACCO, current: false }, { path: TOBACCO }]) {
    const { calls, request } = setUpMiddleware(t, () => Response.json(answer));
    const response = await request("/uk/hookah/other/443-cola?x=1", {
      headers: { "sec-fetch-dest": "document" }
    });
    assert.equal(response.status, 307, JSON.stringify(answer));
    assert.equal(
      response.headers.get("location"),
      "https://store.example/uk/tobacco/darkside/443-cola?x=1"
    );
    assert.equal(calls.length, 1);
  }
});

test("a redirect is permanent only when a lookup against the CMS state confirms its path", async (t) => {
  const MOVED = ["hookah", "other", "443-cola"];
  const cases = [
    [() => Response.json({ path: TOBACCO, current: false }), 307, TOBACCO],
    [() => Response.json({ path: MOVED, current: false }), 307, MOVED],
    [() => new Response("down", { status: 503 }), 307, TOBACCO],
    [
      () => {
        throw new TypeError("fetch failed");
      },
      307,
      TOBACCO
    ],
    [
      () =>
        Response.json({ path: ["hookah", "karma", "443-cola"], current: true })
    ]
  ];
  for (const [fresh, status, location] of cases) {
    const { request } = setUpMiddleware(t, (url) =>
      url.endsWith("?fresh=1")
        ? fresh()
        : Response.json({ path: TOBACCO, current: true })
    );
    const response = await request("/uk/hookah/karma/443-cola?x=1", {
      headers: { "sec-fetch-dest": "document" }
    });
    if (!status) {
      assert.equal(response, undefined);
      continue;
    }
    assert.equal(response.status, status, String(fresh));
    assert.equal(
      response.headers.get("location"),
      `https://store.example/uk/${location.join("/")}?x=1`
    );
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
    Response.json({ path: TOBACCO, current: true })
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
    Response.json({ path: TOBACCO, current: true })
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
    [
      "_vercel_jwt=abc",
      "_vercel_jwt=abc",
      "_vercel_jwt=abc",
      "_vercel_jwt=abc",
      undefined,
      undefined
    ]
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
  globalThis.fetch = async () => Response.json({ path: COAL, current: true });
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const localeResponse = new Response("locale response");
  const middleware = createLoader({
    "next-intl/middleware": {
      __esModule: true,
      default: () => () => localeResponse
    },
    "@/utils/navigation": {}
  })(join(src, "middleware.ts")).default;

  const misspelled = await middleware(
    new NextRequest("https://store.example/uk/cola/kokosove/crown/600-coco")
  );
  assert.equal(misspelled, localeResponse);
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
    localeResponse
  );
});

test("HEAD with nothing stored answers 200 without rendering, asking only for stored answers", async (t) => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return String(url).endsWith("?stored=1")
      ? new Response(null, { status: 204 })
      : Response.json({ path: TOBACCO, current: true });
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  let localeCalls = 0;
  const localeResponse = new Response("locale response");
  const middleware = createLoader({
    "next-intl/middleware": {
      __esModule: true,
      default: () => () => {
        localeCalls += 1;
        return localeResponse;
      }
    },
    "@/utils/navigation": {}
  })(join(src, "middleware.ts")).default;
  const head = (path) =>
    middleware(
      new NextRequest(`https://store.example${path}`, { method: "HEAD" })
    );

  for (const path of [
    "/uk/tobacco/darkside/443-cola",
    "/ru/tobacco/darkside/443-old-name",
    "/uk/tobacco/darkside/443-cola?utm_source=x",
    "/uk/coal/kokosove/crown/600-coco",
    "/uk/hookah",
    "/ru/tobacco/darkside",
    "/uk/accessory/chasha/hlyniani",
    "/uk/bong/bonhy/sklyani"
  ]) {
    const response = await head(path);
    assert.equal(response.status, 200, path);
    assert.equal(response.body, null, path);
    assert.equal(
      response.headers.get("content-type"),
      "text/html; charset=utf-8",
      path
    );
    assert.equal(response.headers.get("location"), null, path);
    assert.equal(response.headers.get("x-middleware-rewrite"), null, path);
  }
  assert.deepEqual(calls, [
    "https://store.example/api/product-path/uk/443-cola?stored=1",
    "https://store.example/api/product-path/ru/443-old-name?stored=1",
    "https://store.example/api/product-path/uk/443-cola?stored=1",
    "https://store.example/api/product-path/uk/600-coco?stored=1"
  ]);
  assert.equal(localeCalls, 0);

  calls.length = 0;
  const removed = await head("/uk/tobacco/absolem");
  assert.equal(removed.status, 410);
  assert.equal(await head("/uk/cart"), localeResponse);
  assert.equal(await head("/uk"), localeResponse);
  assert.deepEqual(calls, []);

  const get = await middleware(
    new NextRequest("https://store.example/ru/tobacco/darkside/443-old-name")
  );
  assert.equal(get.status, 308);
  assert.equal(
    get.headers.get("location"),
    "https://store.example/ru/tobacco/darkside/443-cola"
  );
  assert.deepEqual(calls, [
    "https://store.example/api/product-path/ru/443-old-name",
    "https://store.example/api/product-path/ru/443-old-name?fresh=1"
  ]);
});

test("HEAD repeats GET's redirect or 404 when the answer is stored", async (t) => {
  const answers = {};
  const { calls, request } = setUpMiddleware(t, (url) => {
    const stored = url.endsWith("?stored=1");
    const segment = url.split("/").pop().split("?")[0];
    const answer = answers[segment];
    if (stored && answer === undefined)
      return new Response(null, { status: 204 });
    if (answer instanceof Error) throw answer;
    return Response.json(answer ?? { path: null, current: true });
  });
  const both = async (path) => {
    const head = await request(path, { method: "HEAD" });
    const get = await request(path, {
      headers: { "sec-fetch-dest": "document" }
    });
    return { head, get };
  };

  answers["443-old"] = { path: TOBACCO, current: true };
  let { head, get } = await both("/uk/tobacco/darkside/443-old?utm_source=x");
  assert.equal(head.status, 308);
  assert.equal(get.status, 308);
  assert.equal(
    head.headers.get("location"),
    "https://store.example/uk/tobacco/darkside/443-cola?utm_source=x"
  );
  assert.equal(head.headers.get("location"), get.headers.get("location"));

  answers["443-moved"] = { path: TOBACCO, current: false };
  ({ head, get } = await both("/uk/tobacco/darkside/443-moved"));
  assert.equal(head.status, 307);
  assert.equal(get.status, 307);
  assert.equal(head.headers.get("location"), get.headers.get("location"));

  answers["999-gone"] = { path: null, current: true };
  head = await request("/uk/tobacco/darkside/999-gone", { method: "HEAD" });
  assert.equal(head.status, 404);
  assert.equal(head.body, null);
  assert.equal(head.headers.get("location"), null);

  answers["998-unsure"] = { path: null, current: false };
  head = await request("/uk/tobacco/darkside/998-unsure", { method: "HEAD" });
  assert.equal(head.status, 200);

  answers["443-cola"] = { path: TOBACCO, current: true };
  head = await request("/uk/tobacco/darkside/443-cola", { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("location"), null);

  answers["443-evil"] = {
    path: ["tobacco", "//evil.example", "443-cola"],
    current: true
  };
  head = await request("/uk/tobacco/darkside/443-evil", { method: "HEAD" });
  assert.equal(head.status, 200);

  answers["443-down"] = new TypeError("fetch failed");
  head = await request("/uk/tobacco/darkside/443-down", { method: "HEAD" });
  assert.equal(head.status, 200);

  head = await request("/uk/tobacco/darkside/700-unknown", { method: "HEAD" });
  assert.equal(head.status, 200);

  assert.deepEqual(
    calls
      .map(({ url }) => url)
      .filter((url) => url.includes("999-gone") || url.includes("700-unknown")),
    [
      "https://store.example/api/product-path/uk/999-gone?stored=1",
      "https://store.example/api/product-path/uk/700-unknown?stored=1"
    ]
  );
});

test("only product and listing paths are treated as catalog pages", () => {
  const { isCatalogPagePath } = createLoader({})(
    join(src, "lib/headRequest.ts")
  );
  for (const path of [
    "/uk/tobacco/darkside/443-cola",
    "/uk/hookah",
    "/ru/hookah/alpha",
    "/uk/pod/pod-systemy/brand"
  ]) {
    assert.equal(isCatalogPagePath(path), true, path);
  }
  for (const path of [
    "/",
    "/uk",
    "/uk/cart",
    "/uk/blog/vybir-vuhillya",
    "/uk/tobacco/darkside/cola",
    "/en/hookah",
    "/en/top-products",
    "/uk/discount-products/extra",
    "/uk/cached-listing/hookah"
  ]) {
    assert.equal(isCatalogPagePath(path), false, path);
  }
});
