import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";
import { isNotFound } from "./support/next-store.mjs";

const appRoot = fileURLToPath(new URL("..", import.meta.url));

const walk = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
const rel = (path) => relative(src, path).split(sep).join("/");

const localePages = walk(join(src, "app/[locale]"))
  .filter((path) => path.endsWith(`${sep}page.tsx`))
  .map(rel);
const HOME_PAGE = "app/[locale]/page.tsx";
const PRODUCT_PAGES = [
  "app/[locale]/tobacco/[brand]/[tobaccoId]/page.tsx",
  "app/[locale]/hookah/[brand]/[hookahId]/page.tsx",
  "app/[locale]/coal/[type]/[brand]/[coalId]/page.tsx",
  "app/[locale]/accessory/[type]/[brand]/[accessoryId]/page.tsx",
  "app/[locale]/bong/[type]/[brand]/[bongId]/page.tsx",
  "app/[locale]/pod/[type]/[brand]/[podId]/page.tsx"
];
const INFO_PAGES = [
  "app/[locale]/delivery-payment/page.tsx",
  "app/[locale]/returns/page.tsx",
  "app/[locale]/contacts/page.tsx",
  "app/[locale]/about/page.tsx"
];
const BLOG_PAGES = [
  "app/[locale]/blog/page.tsx",
  "app/[locale]/blog/[slug]/page.tsx"
];
const ON_DEMAND_PAGES = [...PRODUCT_PAGES, ...INFO_PAGES, ...BLOG_PAGES];
const CACHED_LISTING_PREFIX = "app/[locale]/cached-listing/";
const CACHED_LISTING_PAGES = localePages.filter((page) =>
  page.startsWith(CACHED_LISTING_PREFIX)
);
const routeOf = (page) => page.replace(/^app/, "").replace(/\/page\.tsx$/, "");
const ON_DEMAND_ROUTES = [...ON_DEMAND_PAGES, ...CACHED_LISTING_PAGES].map(
  routeOf
);

const stubModule = new Proxy(() => {}, {
  get: () => stubModule,
  apply: () => stubModule,
  construct: () => stubModule
});
const loadPage = createLoader(
  new Proxy({}, { has: () => true, get: () => stubModule })
);

test("every locale page except home and on-demand static pages renders per request", () => {
  assert.ok(localePages.includes(HOME_PAGE));
  assert.ok(localePages.length > 10);
  const perRequest = localePages.filter(
    (file) =>
      file !== HOME_PAGE &&
      !ON_DEMAND_PAGES.includes(file) &&
      !CACHED_LISTING_PAGES.includes(file)
  );
  for (const page of perRequest) {
    assert.equal(
      loadPage(join(src, page)).dynamic,
      "force-dynamic",
      `${page} must export dynamic = "force-dynamic"`
    );
  }
});

test("home page is static until an on-demand refresh and serves only known locales", async () => {
  const page = loadPage(join(src, HOME_PAGE));
  assert.equal(page.dynamic, "force-static");
  assert.equal(page.revalidate, false);
  assert.notEqual(page.dynamicParams, false);
  assert.deepEqual(await page.generateStaticParams(), [
    { locale: "uk" },
    { locale: "ru" }
  ]);
});

test("product, info and blog pages are generated on first request and kept until an on-demand refresh", async () => {
  for (const file of ON_DEMAND_PAGES) {
    assert.ok(localePages.includes(file), file);
    const page = loadPage(join(src, file));
    assert.equal(page.dynamic, "force-static", file);
    assert.equal(page.revalidate, false, file);
    assert.equal(page.dynamicParams, undefined, file);
    assert.deepEqual(await page.generateStaticParams(), [], file);
  }
});

test("no layout gives static params, so a page's empty list prerenders nothing at build", () => {
  const layouts = walk(join(src, "app"))
    .filter((path) => /\/layout\.tsx?$/.test(path))
    .map(rel);
  assert.ok(layouts.includes("app/[locale]/layout.tsx"));
  for (const layout of layouts) {
    assert.doesNotMatch(
      readFileSync(join(src, layout), "utf8"),
      /generateStaticParams/,
      layout
    );
  }
});

const LISTING_CATEGORIES =
  /^app\/\[locale\]\/(hookah|tobacco|coal|accessory|bong|pod)(\/|$)/;
const { CACHED_LISTING_ROUTES } = createLoader({})(
  join(src, "lib/cachedListing.ts")
);

test("every category, type, brand and landing listing has a static copy for its clean URL", () => {
  const listings = localePages
    .filter(
      (page) => LISTING_CATEGORIES.test(page) && !PRODUCT_PAGES.includes(page)
    )
    .map((page) => routeOf(page).replace(/^\/\[locale\]\//, ""))
    .sort();
  assert.ok(listings.length > 0);
  assert.deepEqual([...CACHED_LISTING_ROUTES].sort(), listings);
  assert.deepEqual(
    CACHED_LISTING_PAGES.map((page) =>
      routeOf(page).replace(/^\/\[locale\]\/cached-listing\//, "")
    ).sort(),
    listings
  );
});

test("static listing copies render the listing page and are kept until an on-demand refresh", async () => {
  for (const file of CACHED_LISTING_PAGES) {
    const route = file
      .slice(CACHED_LISTING_PREFIX.length)
      .replace(/\/page\.tsx$/, "");
    const original = `app/[locale]/${route}/page.tsx`;
    const source = readFileSync(join(src, file), "utf8");
    assert.match(
      source,
      new RegExp(
        `from "@/app/\\[locale\\]/${route.replace(/[[\]]/g, "\\$&")}/page";`
      ),
      file
    );
    assert.match(source, /export default cachedListingPage\(Page\);/, file);
    assert.match(
      source,
      /export const generateMetadata = cachedListingMetadata\(pageMetadata\);/,
      file
    );
    const page = loadPage(join(src, file));
    assert.equal(page.dynamic, "force-static", file);
    assert.equal(page.revalidate, false, file);
    assert.equal(page.dynamicParams, undefined, file);
    assert.deepEqual(await page.generateStaticParams(), [], file);
    const dynamicPage = loadPage(join(src, original));
    assert.equal(dynamicPage.dynamic, "force-dynamic", original);
    assert.equal(page.maxDuration, dynamicPage.maxDuration, file);
  }
});

test("build prerenders only the two home pages without a time limit", (t) => {
  const manifestPath = join(appRoot, ".next/prerender-manifest.json");
  if (
    !existsSync(join(appRoot, ".next/BUILD_ID")) ||
    !existsSync(manifestPath)
  ) {
    t.skip("no production build output");
    return;
  }
  const buildTime = statSync(join(appRoot, ".next/BUILD_ID")).mtimeMs;
  const sourceTime = Math.max(
    ...walk(src).map((path) => statSync(path).mtimeMs),
    statSync(join(appRoot, "next.config.mjs")).mtimeMs
  );
  if (sourceTime > buildTime) {
    t.skip("production build is older than the source");
    return;
  }
  const { routes, dynamicRoutes } = JSON.parse(
    readFileSync(manifestPath, "utf8")
  );
  const localeRoutes = Object.keys(routes).filter((route) =>
    /^\/(uk|ru)(\/|$)/.test(route)
  );
  assert.deepEqual(localeRoutes.sort(), ["/ru", "/uk"]);
  for (const route of localeRoutes) {
    assert.equal(routes[route].initialRevalidateSeconds, false, route);
  }
  assert.deepEqual(
    Object.keys(dynamicRoutes)
      .filter((route) => route.startsWith("/[locale]"))
      .sort(),
    ["/[locale]", ...ON_DEMAND_ROUTES].sort()
  );
  for (const route of ["/[locale]", ...ON_DEMAND_ROUTES]) {
    assert.equal(dynamicRoutes[route].fallback, null, route);
  }
});

test("every listing route fetches its first product page on the server", () => {
  const listingPages = localePages.filter((page) =>
    /<(BrandPage|ProductsPage)\b/.test(readFileSync(join(src, page), "utf8"))
  );
  assert.equal(listingPages.length, 19);
  for (const page of listingPages) {
    const source = readFileSync(join(src, page), "utf8");
    assert.match(source, /getInitialProductList\(/, page);
    assert.match(source, /initialList=\{initialList\}/, page);
    assert.match(source, /searchParams/, page);
  }
});

test("each listing route gives the server query and the component the same filters", () => {
  const PAIRS = [
    [/\bcategory: (Category\.\w+)/, /\bcategory=\{(Category\.\w+)\}/],
    [/\btype: (params\.type)/, /\btype=\{(params\.type)\}/],
    [/\bbrandSlug: (params\.brand)/, /\bslugBrand=\{(params\.brand)\}/],
    [/\bquery: (GET_\w+)/, /\bquary=\{(GET_\w+)\}/],
    [/\n\s+(defaultFilter)\n/, /\bdefaultFilter=\{(defaultFilter)\}/]
  ];
  let checked = 0;
  for (const page of localePages) {
    const source = readFileSync(join(src, page), "utf8");
    const call = source.match(
      /getInitialProductList\(\{[\s\S]*?\n\s*\}\)/
    )?.[0];
    const element = source.match(/<(BrandPage|ProductsPage)\b[\s\S]*?\/>/)?.[0];
    if (!call && !element) continue;
    checked += 1;
    for (const [inCall, inElement] of PAIRS) {
      assert.equal(
        call.match(inCall)?.[1],
        element.match(inElement)?.[1],
        `${page}: ${inCall}`
      );
    }
  }
  assert.equal(checked, 19);
});

test("only API helpers, account pages and checkout read request headers", () => {
  const readers = walk(src)
    .filter((path) => /\.(ts|tsx)$/.test(path))
    .filter((path) => /from "next\/headers"/.test(readFileSync(path, "utf8")))
    .map(rel);
  assert.deepEqual(readers.sort(), [
    "app/[locale]/cart/checkout/page.tsx",
    "lib/accountPage.ts",
    "utils/helpers/getClientIp.ts"
  ]);
  const importers = walk(src)
    .filter((path) => /\.(ts|tsx)$/.test(path))
    .filter((path) => readFileSync(path, "utf8").includes("lib/accountPage"))
    .map(rel);
  assert.deepEqual(importers.sort(), [
    "app/[locale]/account/page.tsx",
    "app/[locale]/account/profile/page.tsx"
  ]);
});

test("the catalog client asks Strapi without the fetch Data Cache", async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ data: { ping: "pong" } }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };
  try {
    const { gql } = appRequire("@apollo/client");
    const load = createLoader({
      "next/cache": { unstable_cache: () => assert.fail("not cached here") },
      "@/utils/helpers": { getLocale: () => "uk" }
    });
    const { fetchCatalogData } = load(join(src, "lib/server.tsx"));
    const query = gql`
      query Ping($locale: I18NLocaleCode) {
        ping(locale: $locale)
      }
    `;

    await fetchCatalogData(query, { locale: "uk" });
    await fetchCatalogData(query, { locale: "ru" });

    assert.equal(calls.length, 2);
    for (const { init } of calls) {
      assert.equal(init.cache, "no-store");
      assert.equal(init.next, undefined);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const attr = (tag, name) => tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];

const staticImage = (name) => {
  const file = readFileSync(join(src, "assets", name), "utf8");
  const svg = file.match(/<svg\b[^>]*>/)[0];
  return {
    file,
    svg,
    src: `/_next/static/media/${name}.0a1b2c3d.svg`,
    width: Number(attr(svg, "width")),
    height: Number(attr(svg, "height"))
  };
};
const wordmark = staticImage("logo-with-name.svg");
const blackWordmark = staticImage("logo-with-name-black.svg");
const icon = staticImage("logo.svg");
const load = createLoader({
  "@/assets/logo-with-name.svg?url": wordmark,
  "@/assets/logo-with-name-black.svg?url": blackWordmark,
  "@/assets/logo.svg?url": icon,
  "next-intl": { useLocale: () => "uk" },
  "@/utils/navigation": {
    Link: ({ children, href, className }) =>
      React.createElement("a", { href, className }, children)
  }
});
const { DESKTOP_MEDIA, MOBILE_MEDIA, MOBILE_SIZES_MEDIA } = load(
  join(src, "utils/breakpoints.ts")
);
const HeroSlide = load(
  join(src, "componets/organisms/MainSlider/HeroSlide.tsx")
).default;
const { Logo } = load(join(src, "componets/molecules/Logo/index.tsx"));

const heroProps = {
  bannerId: "home_hookah",
  href: "/hookah",
  desktopSrc: "/images/slide-1.webp",
  mobileSrc: "/images/slide-1-mobile.webp",
  alt: "Hero"
};

test("priority hero preloads exactly the file its picture resolves to", () => {
  const html = renderToStaticMarkup(
    React.createElement(HeroSlide, { ...heroProps, priority: true })
  );
  const links = html.match(/<link\b[^>]*>/g);
  const source = html.match(/<source\b[^>]*>/)[0];
  const img = html.match(/<img\b[^>]*>/)[0];
  assert.equal(links.length, 2);

  const mobile = links.find((tag) => attr(tag, "href") === heroProps.mobileSrc);
  const desktop = links.find(
    (tag) => attr(tag, "href") === heroProps.desktopSrc
  );
  assert.equal(attr(source, "media"), MOBILE_MEDIA);
  assert.equal(attr(mobile, "media"), MOBILE_MEDIA);
  assert.equal(attr(desktop, "media"), DESKTOP_MEDIA);
  assert.equal(
    attr(source, "srcSet") ?? attr(source, "srcset"),
    heroProps.mobileSrc
  );
  assert.equal(attr(img, "src"), heroProps.desktopSrc);
  for (const tag of links) {
    assert.equal(attr(tag, "rel"), "preload");
    assert.equal(attr(tag, "as"), "image");
    assert.match(tag, /fetchPriority="high"/i);
  }
  assert.match(img, /loading="eager"/);
});

test("non priority hero stays lazy without preloads", () => {
  const html = renderToStaticMarkup(React.createElement(HeroSlide, heroProps));
  assert.doesNotMatch(html, /<link\b/);
  assert.match(html, /loading="lazy"/);
});

const checkStaticLogo = (img, { file, svg, width, height }) => {
  assert.equal(attr(svg, "width"), attr(img, "width"));
  assert.equal(attr(svg, "height"), attr(img, "height"));
  assert.equal(attr(svg, "viewBox"), `0 0 ${width} ${height}`);
  assert.ok(file.length < 100 * 1024);

  const classes = attr(img, "class").split(" ");
  for (const fixed of [`w-[${width}px]`, `h-[${height}px]`, "max-w-none"]) {
    assert.ok(classes.includes(fixed), `logo keeps ${fixed}`);
  }
};

test("footer and sidebar wordmarks are lazy cacheable images, not inline markup", () => {
  for (const [type, asset] of [
    [undefined, wordmark],
    ["LogoWithNameBlackIcon", blackWordmark]
  ]) {
    const html = renderToStaticMarkup(React.createElement(Logo, { type }));
    const img = html.match(/<img\b[^>]*>/)[0];
    assert.doesNotMatch(html, /<svg\b|<picture\b/);
    assert.match(img, /loading="lazy"/);
    assert.equal(attr(img, "src"), asset.src);
    assert.ok(attr(img, "alt"));
    checkStaticLogo(img, asset);
  }
});

test("header logos load eagerly only at the viewport that shows them", () => {
  for (const [type, media, asset] of [
    ["LogoWithNameIcon", DESKTOP_MEDIA, wordmark],
    ["LogoIcon", MOBILE_MEDIA, icon]
  ]) {
    const html = renderToStaticMarkup(
      React.createElement(Logo, { type, media })
    );
    const source = html.match(/<source\b[^>]*>/)[0];
    const img = html.match(/<img\b[^>]*>/)[0];
    assert.doesNotMatch(html, /<svg\b/);
    assert.equal(attr(source, "media"), media);
    assert.equal(attr(source, "srcSet") ?? attr(source, "srcset"), asset.src);
    assert.match(img, /loading="eager"/);
    assert.ok(attr(img, "src").startsWith("data:"));
    assert.ok(attr(img, "alt"));
    checkStaticLogo(img, asset);
  }
});

const tailwindConfig = createLoader({})(
  join(appRoot, "tailwind.config.ts")
).default;

test("shared media strings follow the Tailwind md breakpoint", () => {
  const md = tailwindConfig.theme.screens.md;
  assert.match(md, /^\d+px$/);
  assert.equal(DESKTOP_MEDIA, `(min-width: ${md})`);
  assert.equal(MOBILE_MEDIA, `not all and (min-width: ${md})`);
  assert.equal(MOBILE_SIZES_MEDIA, `(max-width: ${parseInt(md, 10) - 1}px)`);
});

test("header passes the shared media strings to its logos", () => {
  const RootHeader = createLoader({
    "@/componets/atoms": {
      Header: ({ children }) => React.createElement("header", null, children),
      Wrapper: ({ children }) => React.createElement("div", null, children)
    },
    "@/componets/molecules": {
      Banner: () => null,
      Catalog: () => null,
      FavoritesLink: () => null,
      MainSearch: () => null,
      ShoppingCart: () => null,
      Sidebar: () => null,
      SwitchLanguage: () => null,
      Logo: ({ type = "LogoWithNameIcon", media }) =>
        React.createElement("i", { "data-type": type, "data-media": media })
    }
  })(join(src, "componets/templates/RootHeader/index.tsx")).RootHeader;

  const html = renderToStaticMarkup(React.createElement(RootHeader));
  const mediaByType = Object.fromEntries(
    (html.match(/<i\b[^>]*>/g) ?? []).map((tag) => [
      attr(tag, "data-type"),
      attr(tag, "data-media")
    ])
  );
  assert.deepEqual(mediaByType, {
    LogoWithNameIcon: DESKTOP_MEDIA,
    LogoIcon: MOBILE_MEDIA
  });
});

test("home renders each localized heading and returns 404 for other locales", async () => {
  const { createTranslator } = appRequire("next-intl");
  const page = createLoader({
    "@/componets/organisms": { SectionFAQ: () => null },
    "@/componets/pages": { HomePage: () => null },
    "@/lib/server": {
      getCachedQuery: async () => ({ loading: false, data: {} })
    },
    "next-intl/server": {
      unstable_setRequestLocale: () => {},
      getMessages: async ({ locale }) =>
        JSON.parse(readFileSync(join(appRoot, "messages", `${locale}.json`))),
      getTranslations: async ({ locale, namespace }) =>
        createTranslator({
          locale,
          namespace,
          messages: JSON.parse(
            readFileSync(join(appRoot, "messages", `${locale}.json`))
          )
        })
    }
  })(join(src, HOME_PAGE));
  for (const [locale, heading] of [
    ["uk", "Магазин кальянів Hookah Store"],
    ["ru", "Магазин кальянов Hookah Store"]
  ]) {
    const html = renderToStaticMarkup(
      await page.default({ params: { locale } })
    );
    assert.deepEqual(
      [...html.matchAll(/<h1[^>]*>(.*?)<\/h1>/g)].map((match) => match[1]),
      [heading]
    );
  }
  await assert.rejects(page.default({ params: { locale: "zz" } }), isNotFound);
});
