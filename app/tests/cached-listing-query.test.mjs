import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

globalThis.AsyncLocalStorage ??= AsyncLocalStorage;
const { NextRequest } = appRequire("next/server");
const { adapter } = appRequire("next/dist/server/web/adapter");
const ts = appRequire("typescript");

const load = createLoader({ "@/lib/server": {} });
const {
  LISTING_QUERY_KEYS,
  PAGE_PARAM,
  PRICE_BETWEEN,
  PRICE_FROM,
  hasListingQuery,
  parseFilterParams
} = load(join(src, "utils/catalog/filters.ts"));
const { SORT_PARAM } = load(join(src, "utils/catalog/sort.ts"));
const { canonicalListPage } = load(join(src, "lib/productList.ts"));
const middleware = load(join(src, "middleware.ts")).default;

const ORIGIN = "https://store.example";
const request = (path, init) => new NextRequest(`${ORIGIN}${path}`, init);
const rewriteOf = async (path, init) =>
  (await middleware(request(path, init))).headers.get("x-middleware-rewrite");

const cached = async (path) => {
  const [, locale, ...rest] = path.split("?")[0].split("/");
  assert.equal(
    await rewriteOf(path),
    `${ORIGIN}/${locale}/cached-listing/${rest.join("/")}`,
    path
  );
};
const rendered = async (path, init) =>
  assert.equal(await rewriteOf(path, init), `${ORIGIN}${path}`, path);

test("a query the listing does not read is served from the cached copy", async () => {
  for (const path of [
    "/uk/hookah?utm_source=x&gclid=1",
    "/uk/hookah?fbclid=abc",
    "/uk/hookah?x=123",
    "/ru/tobacco/darkside?utm_medium=cpc&utm_campaign=a%20b",
    "/uk/hookah/kalyany-do-1500-hrn?x=1",
    "/uk/coal/kyiv?srsltid=1",
    "/uk/accessory/chashi/hlyniani/oblako?_ga=1",
    "/uk/hookah?search=amy",
    "/uk/hookah?",
    "/uk/hookah?=",
    "/uk/hookah?&&"
  ]) {
    await cached(path);
  }
});

test("the query of a shopper with a junk parameter never reaches the cached copy", async () => {
  const response = await middleware(request("/uk/hookah?utm_source=x&gclid=1"));
  const rewrite = new URL(response.headers.get("x-middleware-rewrite"));
  assert.equal(rewrite.search, "");
  assert.equal(response.headers.get("location"), null);
});

test("every parameter the listing reads keeps the per-request render", async () => {
  assert.ok(LISTING_QUERY_KEYS.includes(PAGE_PARAM));
  assert.ok(LISTING_QUERY_KEYS.includes(SORT_PARAM));
  for (const key of LISTING_QUERY_KEYS) {
    await rendered(`/uk/hookah?${key}=1`);
    await rendered(`/uk/hookah?utm_source=x&${key}=1`);
  }
});

test("filter parameters are recognised in every shape the listing parses", async () => {
  for (const query of [
    "page=2",
    "page=2&x=1",
    "page=",
    "sort=cheap",
    "sort=unknown",
    "brand.slug=amy",
    "brand.slug.in=amy,totem",
    "price.between=100,200",
    "price.gte=100",
    "numberOf.gt=0",
    "packWeight.in=50",
    "currentProduct.bong.iceNotches=true",
    "currentProduct.tobacco.weights.size.in=50",
    "type.slugType=x",
    "x=1&sort=cheap&utm_source=y"
  ]) {
    await rendered(`/uk/hookah?${query}`);
  }
});

test("encoded and repeated names are read the way the page reads them", async () => {
  for (const query of [
    "%70age=2",
    "%73ort=cheap",
    "brand%2Eslug=amy",
    "page=2&page=3",
    "utm_source=x&page=1&utm_source=y"
  ]) {
    await rendered(`/uk/hookah?${query}`);
  }
});

test("names the page compares by case are junk in any other case", async () => {
  for (const query of [
    "PAGE=2",
    "Sort=cheap",
    "Brand.slug=amy",
    "PRICE.gte=1"
  ]) {
    const entries = Object.fromEntries(new URLSearchParams(query));
    assert.equal(canonicalListPage(entries), 1, query);
    assert.deepEqual(parseFilterParams(new URLSearchParams(query)), {}, query);
    await cached(`/uk/hookah?${query}`);
  }
});

test("names the filter parser drops are junk too", async () => {
  for (const query of [
    "price.constructor=1",
    "__proto__=1",
    "toString=1",
    "pages=2",
    "sorting=1"
  ]) {
    assert.deepEqual(parseFilterParams(new URLSearchParams(query)), {}, query);
    await cached(`/uk/hookah?${query}`);
  }
});

test("only GET and HEAD are served from the cached copy", async () => {
  for (const method of ["POST", "PUT", "OPTIONS"]) {
    await rendered("/uk/hookah?x=1", { method });
  }
});

test("HEAD on a listing with any query is answered before the cached copy is chosen", async () => {
  const { headResponse } = load(join(src, "lib/headRequest.ts"));
  for (const query of ["x=1", "utm_source=x", "page=2", ""]) {
    const response = await middleware(
      request(`/uk/hookah?${query}`, { method: "HEAD" })
    );
    assert.equal(response.status, 200, query);
    assert.equal(response.headers.get("x-middleware-rewrite"), null, query);
    assert.deepEqual(
      Object.fromEntries(response.headers),
      Object.fromEntries(headResponse(200).headers),
      query
    );
  }
});

test("a city selection still moves its list parameters away and keeps the rest", async () => {
  const response = await middleware(
    request("/uk/hookah/kyiv?utm_source=x&page=2&page=1&sort=cheap")
  );
  assert.equal(response.status, 308);
  assert.equal(
    response.headers.get("location"),
    `${ORIGIN}/uk/hookah/kyiv?utm_source=x`
  );
  await cached("/uk/hookah/kyiv?utm_source=x");
});

test("only exact localized promo HEAD requests bypass the page render", async () => {
  for (const locale of ["uk", "ru"]) {
    for (const promo of ["top-products", "new-products", "discount-products"]) {
      const path = `/${locale}/${promo}`;
      for (const url of [path, path + "?page=999"]) {
        const response = await middleware(request(url, { method: "HEAD" }));
        assert.equal(response.status, 200, url);
        assert.equal(response.body, null, url);
        assert.equal(response.headers.get("x-middleware-rewrite"), null, url);
        assert.match(response.headers.get("cache-control"), /must-revalidate/);
        await rendered(url);
      }
      await rendered(path + "/other", { method: "HEAD" });
    }
  }
});

test("overruns reach the selection page without a redirect or a cached first page", async () => {
  for (const locale of ["uk", "ru"]) {
    for (const path of [
      "hookah/kyiv",
      "tobacco/swipe/lviv",
      "hookah/kalyany-dlia-domu"
    ]) {
      for (const query of [
        "page=2",
        "page=1&page=3&sort=cheap",
        "page=10000"
      ]) {
        const url = `/${locale}/${path}?${query}`;
        await rendered(url);
        await rendered(url, {
          headers: { rsc: "1", "sec-fetch-dest": "empty" }
        });
      }
    }
  }
});

// What the middleware and the page see differs from the address: Next renames
// its internal query names before the middleware runs.
const throughNext = async (path, headers = {}) =>
  (
    await adapter({
      page: "/middleware",
      handler: middleware,
      request: {
        url: `${ORIGIN}${path}`,
        method: "GET",
        headers,
        nextConfig: {}
      }
    })
  ).response.headers;

test("Next's prefixed spelling of a listing parameter keeps the per-request render", async () => {
  for (const query of ["nxtPpage=2", "nxtIsort=cheap", "nxtPbrand.slug=amy"]) {
    const headers = await throughNext(`/uk/hookah?${query}`);
    assert.doesNotMatch(
      headers.get("x-middleware-rewrite"),
      /cached-listing/,
      query
    );
  }
});

test("a client navigation with junk gets the cached copy and keeps its cache-busting parameter", async () => {
  const headers = await throughNext("/uk/hookah?utm_source=x&_rsc=abc", {
    rsc: "1"
  });
  assert.equal(
    headers.get("x-middleware-rewrite"),
    `${ORIGIN}/uk/cached-listing/hookah?_rsc=abc`
  );
});

const walk = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });

const resolveImport = (from, specifier) => {
  if (!specifier.startsWith("@/") && !specifier.startsWith(".")) return;
  const base = specifier.startsWith("@/")
    ? join(src, specifier.slice(2))
    : resolve(dirname(from), specifier);
  return [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    join(base, "index.ts"),
    join(base, "index.tsx")
  ].find((path) => existsSync(path) && statSync(path).isFile());
};

// Everything a cached listing imports, server and client.
const listingModules = () => {
  const seen = new Set();
  const visit = (file) => {
    if (seen.has(file) || !/\.tsx?$/.test(file)) return;
    seen.add(file);
    const { importedFiles } = ts.preProcessFile(
      readFileSync(file, "utf8"),
      true,
      true
    );
    for (const { fileName } of importedFiles) {
      const target = resolveImport(file, fileName);
      if (target) visit(target);
    }
  };
  walk(join(src, "app/[locale]/cached-listing")).forEach(visit);
  return [...seen];
};

const AWAITED = "\\(\\s*await\\s+(?:props\\.)?searchParams\\s*\\)";
const SEARCH_PARAMS = `(?:\\bsearchParams|\\buseSearchParams\\(\\)|${AWAITED})`;
const RECEIVER = `(?:${SEARCH_PARAMS}|\\b(?:params|query|search)|URLSearchParams\\([^()]*(?:\\([^()]*\\))?[^()]*\\))`;
const EXPRESSION = "\\s*(?<expression>[^)\\]]+?)\\s*[)\\]]";
const READS = [
  `${SEARCH_PARAMS}\\s*\\??\\.(?<property>[A-Za-z_$][\\w$]*)(?![\\w$]|\\s*\\()`,
  `${SEARCH_PARAMS}\\s*(?:\\?\\.)?\\[${EXPRESSION}`,
  `${RECEIVER}\\s*\\??\\.(?:get|getAll|has)\\(${EXPRESSION}`,
  `(?<expression>["'\`][^"'\`\\n]+["'\`]|\\b[A-Za-z_$][\\w$]*)\\s+in\\s+${SEARCH_PARAMS}(?![\\w$])`
];
const DESTRUCTURED = new RegExp(
  `(?:const|let)\\s*\\{([^}]*)\\}\\s*(?::[^=]*)?=\\s*(?:(?:await\\s+)?(?:props\\.)?searchParams\\b|${AWAITED})`,
  "g"
);
const LITERAL = /^(?:"([^"]*)"|'([^']*)'|`([^`$]*)`)$/;
const CONSTANTS = { PAGE_PARAM, SORT_PARAM, PRICE_BETWEEN, PRICE_FROM };
// Reads that never change a listing's server HTML, or that the scan cannot name.
const ALLOWED_READS = new Map([
  [
    "lib/accountReturn.ts returnTo",
    "address of the account page, read when the language is switched"
  ],
  ["lib/posthog.ts ScCid", "ad click id, read by analytics in the browser"],
  ["lib/posthog.ts SsCid", "ad click id, read by analytics in the browser"],
  ["lib/posthog.ts key", "campaign names, read by analytics in the browser"],
  ["lib/carrierLookup.ts method", "query of the carrier API route"],
  ["lib/carrierLookup.ts location", "query of the carrier API route"],
  ["lib/carrierLookup.ts cityName", "query of the carrier API route"],
  ["lib/carrierLookup.ts findByString", "query of the carrier API route"],
  ["lib/carrierLookup.ts settlementRef", "query of the carrier API route"],
  ["lib/carrierLookup.ts typeOfWarehouseRef", "query of the carrier API route"],
  ["lib/carrierLookup.ts warehouseRef", "query of the carrier API route"],
  ["utils/catalog/filters.ts key", "hasListingQuery walking the known names"]
]);

const resolveName = (expression) => {
  const literal = LITERAL.exec(expression);
  if (literal) return literal.slice(1).find((part) => part !== undefined);
  return Object.hasOwn(CONSTANTS, expression)
    ? CONSTANTS[expression]
    : undefined;
};

// `name` is undefined when the source does not say which parameter is read.
const parameterReads = (source) => {
  const at = (match) => source.slice(0, match.index).split("\n").length;
  const read = (expression, line) => {
    const name = resolveName(expression);
    return { name, read: name ?? expression, line };
  };
  const reads = READS.flatMap((pattern) =>
    [...source.matchAll(new RegExp(pattern, "g"))].map((match) => {
      const { property, expression } = match.groups;
      return property
        ? { name: property, read: property, line: at(match) }
        : read(expression, at(match));
    })
  );
  for (const match of source.matchAll(DESTRUCTURED)) {
    for (const part of match[1].split(",")) {
      const key = part.split(/[:=]/)[0].trim();
      if (!key) continue;
      const computed = /^\[\s*(.*?)\s*\]$/.exec(key);
      reads.push(
        computed || LITERAL.test(key)
          ? read(computed?.[1] ?? key, at(match))
          : { name: key, read: key, line: at(match) }
      );
    }
  }
  return reads;
};

const checkReads = (path, source) => {
  const names = [];
  const allowed = [];
  for (const { name, read, line } of parameterReads(source)) {
    if (ALLOWED_READS.has(`${path} ${read}`)) {
      allowed.push(`${path} ${read}`);
      continue;
    }
    assert.ok(
      name !== undefined,
      `${path}:${line} reads a parameter named by ${read}`
    );
    assert.ok(
      hasListingQuery(new URLSearchParams([[name, "1"]])),
      `${path}:${line} reads ?${name}, which the middleware drops`
    );
    names.push(name);
  }
  return { names, allowed };
};

test("the scanner sees every way a listing can read a parameter", () => {
  for (const [source, expected] of [
    ['useSearchParams().getAll("view")', "view"],
    ['useSearchParams().get("view")', "view"],
    ['useSearchParams()?.has("view")', "view"],
    ['useSearchParams()\n  .getAll("view")', "view"],
    ["useSearchParams().getAll(SORT_PARAM)", SORT_PARAM],
    ["(await props.searchParams).view", "view"],
    ['(await props.searchParams)["view"]', "view"],
    ['(await searchParams)?.get("view")', "view"],
    ['"view" in (await props.searchParams)', "view"],
    ["const { view }: ListSearchParams = await props.searchParams", "view"],
    ["const { view } = (await props.searchParams)", "view"],
    ['searchParams.getAll("view")', "view"],
    ['searchParams.has("view")', "view"],
    ["params.has(PAGE_PARAM)", PAGE_PARAM],
    ["searchParams?.[PAGE_PARAM]", PAGE_PARAM],
    ["const { [SORT_PARAM]: sort } = searchParams", SORT_PARAM]
  ]) {
    assert.deepEqual(
      parameterReads(source).map(({ name }) => name),
      [expected],
      source
    );
  }
  for (const source of [
    "searchParams.entries()",
    "useSearchParams().toString()",
    "requestDeadlines.get(searchParams)",
    "cleanSearchParams.get(incoming)"
  ]) {
    assert.deepEqual(parameterReads(source), [], source);
  }
  for (const source of [
    "\nsearchParams.get(key)",
    "\nsearchParams[key]",
    "\nuseSearchParams().has(names[0])",
    "\n(await props.searchParams).getAll(`${prefix}.in`)",
    '\nparams.get("vi" + suffix)',
    "\nkey in searchParams",
    "\nconst { [key]: value } = searchParams"
  ]) {
    assert.throws(
      () => checkReads("sample.tsx", source),
      /sample\.tsx:2 reads a parameter named by/,
      source
    );
  }
  assert.throws(
    () => checkReads("sample.tsx", '\nuseSearchParams().get("view")'),
    /sample\.tsx:2 reads \?view, which the middleware drops/
  );
});

test("every parameter named anywhere in a listing is one the middleware knows", () => {
  const files = listingModules();
  assert.ok(files.length > 100, String(files.length));
  const found = new Set();
  const allowed = new Set();
  for (const file of files) {
    const reads = checkReads(relative(src, file), readFileSync(file, "utf8"));
    reads.names.forEach((name) => found.add(name));
    reads.allowed.forEach((entry) => allowed.add(entry));
  }
  assert.ok(found.has(PAGE_PARAM) && found.has(SORT_PARAM), [...found].join());
  // An entry nothing needs any more would hide the next read of that name.
  assert.deepEqual([...allowed].sort(), [...ALLOWED_READS.keys()].sort());
});
