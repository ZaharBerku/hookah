import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { test } from "node:test";

import { priceData, priceServer } from "./support/category-prices.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";
import { isNotFound, runInRender } from "./support/next-store.mjs";

globalThis.AsyncLocalStorage ??= AsyncLocalStorage;
const { NextRequest } = appRequire("next/server");
const { getSortedRoutes } = appRequire(
  "next/dist/shared/lib/router/utils/sorted-routes"
);
const { getRouteRegex } = appRequire(
  "next/dist/shared/lib/router/utils/route-regex"
);

const {
  CACHED_LISTING_ROUTES,
  CACHED_LISTING_SEGMENT,
  cachedListingPathname,
  listingPrefetch,
  publicPathname
} = createLoader({})(join(src, "lib/cachedListing.ts"));

const walk = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });

const appDir = join(src, "app");
const pageRoutes = walk(appDir)
  .filter((path) => path.endsWith(`${sep}page.tsx`))
  .map((path) => `/${relative(appDir, dirname(path)).split(sep).join("/")}`)
  .filter((route) => route.startsWith("/[locale]/"));
const sortedRoutes = getSortedRoutes(pageRoutes);
const matchers = sortedRoutes.map((route) => [route, getRouteRegex(route).re]);
// The route Next renders for a pathname: specific segments before dynamic ones, catch-all last.
const routeFor = (pathname) =>
  matchers.find(([, regex]) => regex.test(pathname))?.[0];

const listingRoutes = new Set(
  CACHED_LISTING_ROUTES.map((route) => `/[locale]/${route}`)
);

const literalsAt = (index) => [
  ...new Set(
    pageRoutes
      .map((route) => route.split("/")[index])
      .filter((part) => part && !part.startsWith("["))
  )
];

// Concrete URLs for every page route, with dynamic segments set to a sample and to every static name
// used at the same depth, so the static-before-dynamic precedence is covered.
const sampleUrls = () => {
  const urls = new Set();
  for (const route of pageRoutes) {
    const parts = route.split("/");
    if (parts.some((part) => part.startsWith("[..."))) continue;
    let paths = [""];
    parts.slice(1).forEach((part, offset) => {
      const index = offset + 1;
      const values =
        part === "[locale]"
          ? ["uk", "ru"]
          : part.startsWith("[")
            ? ["sample-1", ...literalsAt(index)]
            : [part];
      paths = paths.flatMap((path) =>
        values.map((value) => `${path}/${value}`)
      );
    });
    for (const path of paths) urls.add(path);
  }
  return [...urls];
};

test("a clean URL gets the static copy exactly when Next renders it with a listing route", () => {
  const urls = sampleUrls();
  assert.ok(urls.length > 1000, String(urls.length));
  let rewritten = 0;
  for (const url of urls) {
    const route = routeFor(url);
    const target = cachedListingPathname(url);
    if (listingRoutes.has(route)) {
      rewritten++;
      assert.equal(
        routeFor(target),
        route.replace("/[locale]/", `/[locale]/${CACHED_LISTING_SEGMENT}/`),
        url
      );
      assert.equal(publicPathname(target), url);
    } else {
      assert.equal(target, undefined, `${url} -> ${route}`);
    }
  }
  assert.ok(rewritten > 100, String(rewritten));
});

test("only the storefront locales and complete paths have a static copy", () => {
  const { locales } = createLoader({
    "next-intl/navigation": {
      createLocalizedPathnamesNavigation: () => ({})
    }
  })(join(src, "utils/navigation/index.ts"));
  for (const locale of locales) {
    assert.equal(
      cachedListingPathname(`/${locale}/hookah`),
      `/${locale}/${CACHED_LISTING_SEGMENT}/hookah`
    );
  }
  for (const path of [
    "/de/hookah",
    "/hookah",
    "/uk",
    "/uk/",
    "/uk/hookah/",
    "/uk//hookah",
    "/uk/HOOKAH",
    "/uk/hookah//"
  ]) {
    assert.equal(cachedListingPathname(path), undefined, path);
  }
});

test("hooks report the address the visitor sees while a static copy renders", () => {
  for (const [rendered, visible] of [
    ["/uk/cached-listing/hookah", "/uk/hookah"],
    [
      "/ru/cached-listing/bong/sklyani-bongi/sklyani",
      "/ru/bong/sklyani-bongi/sklyani"
    ],
    ["/cached-listing/tobacco/darkside", "/tobacco/darkside"],
    ["/uk/hookah", "/uk/hookah"],
    ["/uk/hookah/cached-listing", "/uk/hookah/cached-listing"],
    ["/uk/cached-listings/hookah", "/uk/cached-listings/hookah"],
    ["/", "/"]
  ]) {
    assert.equal(publicPathname(rendered), visible, rendered);
  }

  const { usePathname } = createLoader({
    "next-intl/navigation": {
      createLocalizedPathnamesNavigation: () => ({
        usePathname: () => "/cached-listing/hookah/kyiv"
      })
    }
  })(join(src, "utils/navigation/index.ts"));
  assert.equal(usePathname(), "/hookah/kyiv");

  const { usePublicPathname } = createLoader({
    "next/navigation": { usePathname: () => "/uk/cached-listing/coal" }
  })(join(src, "hooks/usePublicPathname.ts"));
  assert.equal(usePublicPathname(), "/uk/coal");
});

test("client code reads the pathname only through the hooks that hide the static copy", () => {
  const readers = walk(src)
    .filter((path) => /\.(ts|tsx)$/.test(path))
    .filter((path) => {
      const source = readFileSync(path, "utf8");
      return (
        /import\s*{[^}]*\busePathname\b[^}]*}\s*from\s*"next\/navigation"/.test(
          source
        ) ||
        /\buseSelectedLayoutSegments?\b/.test(source) ||
        /from\s*"next-intl\/navigation"/.test(source)
      );
    })
    .map((path) => relative(src, path).split(sep).join("/"))
    .sort();
  assert.deepEqual(readers, [
    "hooks/usePublicPathname.ts",
    "utils/navigation/index.ts"
  ]);
});

test("links to a cached listing do not prefetch it; other links keep the default", () => {
  for (const href of [
    "/hookah",
    "/uk/hookah",
    "/ru/tobacco/darkside",
    "/coal/kokosove/crown",
    "/uk/hookah/kalyany-do-1500-hrn",
    "/accessory/chasha/hlyniani/oblako",
    "/uk/hookah#faq",
    "/hookah#faq",
    "/ru/tobacco/darkside#"
  ]) {
    assert.equal(listingPrefetch(href), false, href);
  }
  for (const href of [
    "/",
    "/uk",
    "/cart",
    "/uk/delivery-payment",
    "/blog/yak-vybraty",
    "/uk/hookah/amy/123-amy-deluxe",
    "/uk/hookah?page=2",
    "/uk/hookah?page=2#faq",
    "/uk#faq",
    "/uk/delivery-payment#faq",
    "#",
    "#faq",
    "https://example.com/uk/hookah",
    { pathname: "/hookah" },
    undefined
  ]) {
    assert.equal(listingPrefetch(href), undefined, JSON.stringify(href));
  }
});

test("both link components apply the listing prefetch default and keep an explicit choice", () => {
  const React = appRequire("react");
  const { renderToStaticMarkup } = appRequire("react-dom/server");
  const seen = [];
  const Recorder = React.forwardRef((props, ref) => {
    seen.push({ href: props.href, prefetch: props.prefetch, ref });
    return null;
  });
  const NextLink = createLoader({ "next/link": Recorder })(
    join(src, "utils/navigation/link.ts")
  ).default;
  const { Link: IntlLink } = createLoader({
    "next-intl/navigation": {
      createLocalizedPathnamesNavigation: () => ({ Link: Recorder })
    }
  })(join(src, "utils/navigation/index.ts"));
  for (const Link of [NextLink, IntlLink]) {
    seen.length = 0;
    const ref = React.createRef();
    renderToStaticMarkup(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(Link, { href: "/uk/hookah/yahya", ref }),
        React.createElement(Link, { href: "/uk/hookah", prefetch: true }),
        React.createElement(Link, { href: "/uk/delivery-payment" })
      )
    );
    assert.deepEqual(
      seen.map(({ href, prefetch }) => [href, prefetch]),
      [
        ["/uk/hookah/yahya", false],
        ["/uk/hookah", true],
        ["/uk/delivery-payment", undefined]
      ]
    );
    assert.equal(seen[0].ref, ref);
  }
  const direct = walk(src)
    .filter((path) => /\.(ts|tsx)$/.test(path))
    .filter((path) => /from\s*"next\/link"/.test(readFileSync(path, "utf8")))
    .map((path) => relative(src, path).split(sep).join("/"));
  assert.deepEqual(direct, ["utils/navigation/link.ts"]);
});

const loadMiddleware = () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ path: null });
  const middleware = createLoader({})(join(src, "middleware.ts")).default;
  return {
    middleware,
    restore: () => {
      globalThis.fetch = originalFetch;
    }
  };
};

test("middleware serves clean listing URLs from their static copy", async (t) => {
  const { middleware, restore } = loadMiddleware();
  t.after(restore);
  for (const [path, target] of [
    ["/uk/hookah", "/uk/cached-listing/hookah"],
    ["/ru/tobacco/darkside", "/ru/cached-listing/tobacco/darkside"],
    [
      "/uk/hookah/kalyany-do-1500-hrn",
      "/uk/cached-listing/hookah/kalyany-do-1500-hrn"
    ],
    ["/uk/coal/kokosove/crown", "/uk/cached-listing/coal/kokosove/crown"],
    [
      "/uk/accessory/chashi/hlyniani/oblako",
      "/uk/cached-listing/accessory/chashi/hlyniani/oblako"
    ],
    [
      "/ru/bong/sklyani-bongi/sklyani",
      "/ru/cached-listing/bong/sklyani-bongi/sklyani"
    ],
    ["/uk/pod/kartrydzhi", "/uk/cached-listing/pod/kartrydzhi"],
    ["/ru/pod", "/ru/cached-listing/pod"],
    [
      "/uk/pod/pod-systemy/elf-bar",
      "/uk/cached-listing/pod/pod-systemy/elf-bar"
    ],
    [
      "/uk/hookah/%D0%B1%D1%80%D0%B5%D0%BD%D0%B4",
      "/uk/cached-listing/hookah/%D0%B1%D1%80%D0%B5%D0%BD%D0%B4"
    ]
  ]) {
    const response = await middleware(
      new NextRequest(`https://store.example${path}`)
    );
    assert.equal(
      response.headers.get("x-middleware-rewrite"),
      `https://store.example${target}`,
      path
    );
    assert.equal(
      response.headers.get("x-middleware-request-x-next-intl-locale"),
      path.split("/")[1],
      path
    );
    const head = await middleware(
      new NextRequest(`https://store.example${path}`, { method: "HEAD" })
    );
    assert.equal(head.status, 200, `HEAD ${path}`);
    assert.equal(
      head.headers.get("x-middleware-rewrite"),
      null,
      `HEAD ${path}`
    );
  }
});

test("middleware keeps per-request rendering for queries, products and other pages", async (t) => {
  const { middleware, restore } = loadMiddleware();
  t.after(restore);
  for (const path of [
    "/uk/hookah?page=2",
    "/uk/hookah?sort=cheap",
    "/uk/hookah?brand.slug=amy",
    "/uk/tobacco/darkside?page=3",
    "/uk/hookah/amy/123-amy-deluxe",
    "/uk/coal/kokosove/crown/600-coco",
    "/uk/accessory/chashi/oblako/77-bowl",
    "/uk/bong/sklyani-bongi/grace/5-bong",
    "/uk",
    "/uk/cart",
    "/uk/search",
    "/uk/top-products",
    "/uk/blog/yak-vybraty-kalyan",
    "/uk/delivery-payment"
  ]) {
    const url = `https://store.example${path}`;
    const response = await middleware(new NextRequest(url));
    assert.equal(response.headers.get("x-middleware-rewrite"), url, path);
  }
  const posted = await middleware(
    new NextRequest("https://store.example/uk/hookah", { method: "POST" })
  );
  assert.equal(
    posted.headers.get("x-middleware-rewrite"),
    "https://store.example/uk/hookah"
  );
});

test("middleware answers 404 to direct requests for a cached copy under any locale", async (t) => {
  const { middleware, restore } = loadMiddleware();
  t.after(restore);
  const { config } = createLoader({})(join(src, "middleware.ts"));
  const { pathToRegexp } = appRequire("next/dist/compiled/path-to-regexp");
  for (const path of [
    "/uk/cached-listing/hookah",
    "/uk/cached-listing/hookah?sort=cheap",
    "/ru/cached-listing/tobacco/darkside",
    "/uk/cached-listing",
    "/de/cached-listing/hookah",
    "/xx/cached-listing/tobacco/abc",
    "/uk/cached%2Dlisting/hookah",
    "/uk/cached%2dlisting/tobacco/abc",
    "/uk/cached-listing/%E0%A4%A"
  ]) {
    const { pathname } = new URL(path, "https://store.example");
    assert.ok(
      config.matcher.some((pattern) => pathToRegexp(pattern).test(pathname)),
      path
    );
    for (const method of ["GET", "HEAD"]) {
      const response = await middleware(
        new NextRequest(`https://store.example${path}`, { method })
      );
      assert.equal(response.status, 404, `${method} ${path}`);
      assert.equal(response.headers.get("x-middleware-rewrite"), null, path);
      assert.equal(response.headers.get("location"), null, path);
    }
  }
  for (const path of ["/uk/hookah/cached", "/uk/hookah/cached-listings"]) {
    const response = await middleware(
      new NextRequest(`https://store.example${path}`)
    );
    assert.notEqual(response.status, 404, path);
  }
});

const loadRoute = () => {
  const events = [];
  const route = createLoader({
    "next-intl/server": {
      unstable_setRequestLocale: (locale) => events.push(["locale", locale])
    },
    "@/lib/catalogRead": {
      confirmCatalogRender: async () => {
        events.push(["confirm"]);
      },
      catalogNotFound: async () => {
        events.push(["catalogNotFound"]);
        appRequire("next/navigation").notFound();
      }
    }
  })(join(src, "lib/cachedListingRoute.ts"));
  return { events, ...route };
};

test("a static copy renders the clean URL and confirms its catalog reads before it is stored", async () => {
  const { events, cachedListingPage, cachedListingMetadata } = loadRoute();
  const props = {
    params: Promise.resolve({ locale: "ru", brand: "amy" }),
    searchParams: Promise.resolve({ page: "2", sort: "cheap" })
  };
  const page = cachedListingPage(async (received) => {
    events.push([
      "render",
      { params: received.params, searchParams: await received.searchParams }
    ]);
    return "element";
  });
  assert.equal(await page(props), "element");
  assert.deepEqual(events, [
    ["locale", "ru"],
    ["render", { params: props.params, searchParams: {} }],
    ["confirm"]
  ]);

  events.length = 0;
  const metadata = cachedListingMetadata(async (received) => {
    events.push(["metadata", await received.searchParams]);
    return { title: "Amy" };
  });
  assert.deepEqual(await metadata(props), { title: "Amy" });
  assert.deepEqual(events, [["locale", "ru"], ["metadata", {}], ["confirm"]]);
});

test("page and metadata of one request share one clean URL, so they share its read budget", async () => {
  const { cachedListingPage, cachedListingMetadata } = loadRoute();
  const received = [];
  const page = cachedListingPage(async (props) =>
    received.push(await props.searchParams)
  );
  const metadata = cachedListingMetadata(async (props) =>
    received.push(await props.searchParams)
  );
  const params = Promise.resolve({ locale: "uk" });
  const request = Promise.resolve({ page: "2" });
  await page({ params, searchParams: request });
  await metadata({ params, searchParams: request });
  await metadata({ params, searchParams: Promise.resolve({ page: "2" }) });
  assert.deepEqual(received, [{}, {}, {}]);
  assert.equal(received[0], received[1]);
  assert.notEqual(received[2], received[0]);
  assert.notEqual(received[0], await request);
});

test("a static copy for an unsupported locale is not found before anything renders", async () => {
  for (const wrap of ["cachedListingPage", "cachedListingMetadata"]) {
    const route = loadRoute();
    let rendered = false;
    for (const locale of ["de", "xx", "", undefined]) {
      await assert.rejects(
        route[wrap](() => {
          rendered = true;
        })({
          params: Promise.resolve({ locale }),
          searchParams: Promise.resolve({})
        }),
        isNotFound,
        `${wrap} ${locale}`
      );
    }
    assert.equal(rendered, false);
    assert.deepEqual(route.events, []);
  }
});

test("a static copy keeps a missing listing's 404 only briefly and passes other failures on", async () => {
  const { notFound } = appRequire("next/navigation");
  const { events, cachedListingPage, cachedListingMetadata } = loadRoute();
  const props = {
    params: Promise.resolve({ locale: "uk", brand: "gone" }),
    searchParams: Promise.resolve({})
  };
  for (const wrap of [cachedListingPage, cachedListingMetadata]) {
    events.length = 0;
    await assert.rejects(wrap(() => notFound())(props), isNotFound);
    assert.deepEqual(events, [["locale", "uk"], ["catalogNotFound"]]);

    events.length = 0;
    const failure = new Error("Strapi is down");
    await assert.rejects(
      wrap(async () => {
        throw failure;
      })(props),
      (error) => error === failure
    );
    assert.deepEqual(events, [["locale", "uk"]]);
  }
});

const inStaticRender = async (render) => {
  const store = { isStaticGeneration: true, revalidate: false, tags: [] };
  const value = await runInRender(store, render);
  return { value, store };
};

const failingServer = {
  "@/lib/server": {
    ...priceServer(() => {
      throw new Error("Strapi is down");
    }),
    cachedQuery: async () => {
      throw new Error("Strapi is down");
    }
  }
};

test("listing fallbacks are stored for a minute instead of until the next publication", async (t) => {
  t.mock.method(console, "error", () => {});
  const load = createLoader(failingServer);
  const { getCategoryMinPrice } = load(join(src, "lib/categoryPrice.ts"));
  const { listingFilter } = load(join(src, "lib/listingFilter.ts"));
  const { getInitialProductList } = load(join(src, "lib/productList.ts"));
  for (const [render, expected] of [
    [() => getCategoryMinPrice("hookah"), null],
    [
      async () =>
        (await listingFilter({ locale: "uk", category: "bong", page: "/bong" }))
          .filterMissing,
      false
    ],
    [
      () =>
        getInitialProductList({
          locale: "uk",
          category: "hookah",
          timeoutMs: 1000
        }),
      null
    ]
  ]) {
    const { value, store } = await inStaticRender(render);
    assert.equal(value, expected);
    assert.equal(store.revalidate, 60);
  }

  const answering = (products) =>
    createLoader({
      "@/lib/server": {
        cachedQuery: async () => ({
          data: {
            products: {
              data: products,
              meta: {
                pagination: {
                  page: 1,
                  pageSize: 24,
                  pageCount: products.length ? 1 : 0,
                  total: products.length
                }
              }
            },
            counted: { meta: { pagination: { total: 0 } } }
          }
        })
      }
    })(join(src, "lib/productList.ts")).getInitialProductList;
  const product = {
    attributes: {
      category: { data: { attributes: { name: "hookah" } } },
      brand: { data: { attributes: { name: "Amy" } } }
    }
  };
  for (const [category, products, revalidate] of [
    ["hookah", [], 60],
    ["bong", [], 60],
    ["hookah", [product], false],
    ["bong", [product], false]
  ]) {
    const { value, store } = await inStaticRender(() =>
      answering(products)({ locale: "uk", category })
    );
    assert.equal(value.products.length, products.length, category);
    assert.equal(value.pagination.total, products.length, category);
    assert.equal(
      store.revalidate,
      revalidate,
      `${category} ${products.length}`
    );
  }
});

test("a listing's product and price reads mark the page for publications of its own listing", async () => {
  const calls = [];
  const load = createLoader({
    "@/lib/server": {
      cachedCatalog: async (_key, load, options) => {
        calls.push(options);
        return load();
      },
      fetchCatalogData: async () => priceData(),
      cachedQuery: async (options) => {
        calls.push(options);
        return {
          data: {
            products: {
              data: [],
              meta: {
                pagination: { page: 1, pageSize: 24, pageCount: 0, total: 0 }
              }
            }
          }
        };
      }
    }
  });
  const { LISTS_PAGE_TAG } = load(join(src, "lib/catalogRead.ts"));
  const { getCategoryMinPrice } = load(join(src, "lib/categoryPrice.ts"));
  const { getInitialProductList } = load(join(src, "lib/productList.ts"));
  await getInitialProductList({ locale: "uk", category: "coal" });
  await getCategoryMinPrice("coal");
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.deepEqual(call.pageTags, [LISTS_PAGE_TAG, "catalog:l:coal"]);
  }
});
