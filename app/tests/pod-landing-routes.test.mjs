import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";
import { redirectOf } from "./support/next-store.mjs";

const { renderToStaticMarkup } = appRequire("react-dom/server");
const { createTranslator } = appRequire("next-intl");
const { getSortedRoutes } = appRequire(
  "next/dist/shared/lib/router/utils/sorted-routes"
);
const { getRouteRegex } = appRequire(
  "next/dist/shared/lib/router/utils/route-regex"
);

const BASE = "https://hookahstore.com.ua";
const LOCALES = ["uk", "ru"];
const messages = Object.fromEntries(
  LOCALES.map((locale) => [
    locale,
    JSON.parse(
      readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
    )
  ])
);
const registry = createLoader({})(
  resolve(src, "utils/catalog/catalogLandings.ts")
);

const TYPE_SLUGS = ["do-500-hrn", "z-ekranom", "z-knopkoiu"];
const CARTRIDGE_SLUGS = ["dlia-elfx", "0-6-om", "0-8-om"];
const CITIES = registry.CITY_SLUGS;

const appDir = join(src, "app");
const walk = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
const matchers = getSortedRoutes(
  walk(appDir)
    .filter((path) => path.endsWith(`${sep}page.tsx`))
    .map((path) => `/${relative(appDir, dirname(path)).split(sep).join("/")}`)
    .filter((route) => route.startsWith("/[locale]/"))
).map((route) => [route, getRouteRegex(route).re]);
const routeFor = (pathname) =>
  matchers.find(([, regex]) => regex.test(pathname))?.[0];

test("pod landing and city URLs reach their own folders and nothing else does", () => {
  for (const locale of LOCALES) {
    for (const slug of [...TYPE_SLUGS, ...CITIES])
      assert.equal(
        routeFor(`/${locale}/pod/pod-systemy/${slug}`),
        `/[locale]/pod/pod-systemy/${slug}`
      );
    for (const slug of CARTRIDGE_SLUGS)
      assert.equal(
        routeFor(`/${locale}/pod/kartrydzhi/${slug}`),
        `/[locale]/pod/kartrydzhi/${slug}`
      );
    assert.equal(
      routeFor(`/${locale}/pod/pod-systemy/elf-bar`),
      "/[locale]/pod/[type]/[brand]"
    );
    assert.equal(
      routeFor(`/${locale}/pod/kartrydzhi/kyiv`),
      "/[locale]/pod/[type]/[brand]"
    );
    assert.equal(
      routeFor(`/${locale}/pod/pod-systemy`),
      "/[locale]/pod/[type]"
    );
  }
});

test("each pod landing has one folder wired to the shared module, with a cached mirror", () => {
  const folders = {
    "pod-systemy": ["pod", [...TYPE_SLUGS, ...CITIES]],
    kartrydzhi: ["cartridge", CARTRIDGE_SLUGS]
  };
  for (const [type, [section, slugs]] of Object.entries(folders)) {
    const dir = join(appDir, "[locale]", "pod", type);
    const actual = readdirSync(dir)
      .filter((name) => existsSync(join(dir, name, "page.tsx")))
      .sort();
    assert.deepEqual(actual, [...slugs].sort(), type);
    for (const slug of slugs) {
      const source = readFileSync(join(dir, slug, "page.tsx"), "utf8");
      assert.match(
        source,
        new RegExp(`catalogLandingRoute\\("${section}", "${slug}"\\)`)
      );
      assert.match(source, /export const dynamic = "force-dynamic";/);
      assert.match(source, /export const maxDuration = 45;/);
      const mirror = readFileSync(
        join(
          appDir,
          "[locale]",
          "cached-listing",
          "pod",
          type,
          slug,
          "page.tsx"
        ),
        "utf8"
      );
      assert.ok(
        mirror.includes(`@/app/[locale]/pod/${type}/${slug}/page`),
        slug
      );
      assert.match(mirror, /export const dynamic = "force-static";/);
    }
  }
});

// Carries the digest of what `notFound()` throws.
const NOT_FOUND = Object.assign(new Error("NEXT_NOT_FOUND"), {
  digest: "NEXT_HTTP_ERROR_FALLBACK;404"
});
const stub = () => null;

const connection = (total, data = [], page = 1) => ({
  data,
  meta: {
    pagination: {
      page,
      pageSize: 48,
      pageCount: Math.ceil(total / 48),
      total
    }
  }
});

const operationOf = ({ query }) =>
  query.definitions.find(({ kind }) => kind === "OperationDefinition").name
    .value;

const card = (odId) => ({
  id: String(odId),
  attributes: {
    odId,
    compositeId: `${odId}-pod`,
    name: `Pod ${odId}`,
    price: 700,
    discount: 0,
    numberOf: 10,
    category: { data: { attributes: { name: "pod" } } },
    brand: { data: { attributes: { slug: "vaporesso", name: "Vaporesso" } } }
  }
});
const pickedIds = (filters) =>
  filters?.and?.find((part) => part.odId?.in)?.odId.in ?? [];

const strapi =
  (total, picks = false, listed = []) =>
  (request) => {
    const selection = () => ({
      ...(request.variables.picked
        ? {
            picked: {
              data: picks ? pickedIds(request.variables.picked).map(card) : []
            }
          }
        : {}),
      ...(request.variables.fill ? { fill: { data: [] } } : {})
    });
    const answers = {
      GetCityReviews: () => ({ cityReviews: [] }),
      GetLandingPicks: selection,
      GetLandingFill: selection,
      GetLandingSelection: selection,
      GetProductsRange: () => ({
        products: connection(total, listed),
        counted: connection(0)
      }),
      GetProductsQuery: () => ({
        products: connection(total, listed, request.variables.page)
      }),
      GetFilterQuery: () => ({
        filters: { data: [{ attributes: { filter: [] } }] },
        brands: { data: [] }
      })
    };
    const answer = answers[operationOf(request)];
    assert.ok(answer, `unexpected query ${operationOf(request)}`);
    return { data: answer() };
  };

const loadLanding = (total, picks, listed) => {
  const answer = strapi(total, picks, listed);
  return createLoader({
    "@/utils/navigation/link": "a",
    "@/componets/molecules/Breadcrumb": { Breadcrumb: stub },
    "@/componets/organisms/LandingSelection": { LandingSelection: stub },
    "@/componets/organisms/SectionFAQ": { SectionFAQ: stub },
    "@/componets/organisms/SectionText": { SectionText: stub },
    "@/componets/pages/ProductsPage": { ProductsPage: stub },
    "@/componets/pages/BrandPage": { BrandPage: stub },
    "next-intl/server": {
      getMessages: async ({ locale }) => messages[locale],
      getTranslations: async ({ locale, namespace }) =>
        createTranslator({ locale, namespace, messages: messages[locale] })
    },
    "next/navigation": {
      notFound: () => {
        throw NOT_FOUND;
      },
      permanentRedirect: appRequire("next/navigation").permanentRedirect
    },
    "@/lib/server": {
      cachedQuery: async (request) => answer(request),
      getCachedQuery: async (request) => ({
        ...answer(request),
        loading: false
      })
    }
  })(resolve(src, "lib/catalogLanding.tsx"));
};

const withBase = (t) => {
  const previous = process.env.NEXT_PUBLIC_BASE_URL;
  process.env.NEXT_PUBLIC_BASE_URL = BASE;
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_BASE_URL;
    else process.env.NEXT_PUBLIC_BASE_URL = previous;
  });
};

const request = (locale, searchParams = {}) => ({
  params: { locale },
  searchParams
});

for (const locale of LOCALES) {
  test(`pod landings are indexed only with products and keep their canonical in ${locale}`, async (t) => {
    withBase(t);
    const empty = loadLanding(0).catalogLandingRoute("pod", "z-ekranom");
    assert.deepEqual((await empty.generateMetadata(request(locale))).robots, {
      index: false,
      follow: true
    });
    await assert.rejects(
      empty.Page(request(locale, { page: "2" })),
      (error) => {
        assert.deepEqual(redirectOf(error), {
          url: `/${locale}/pod/pod-systemy/z-ekranom`,
          status: 308
        });
        return true;
      }
    );
    const filled = loadLanding(1).catalogLandingRoute("pod", "do-500-hrn");
    const metadata = await filled.generateMetadata(request(locale));
    assert.equal(metadata.robots, undefined);
    assert.equal(
      metadata.alternates.canonical,
      `${BASE}/${locale}/pod/pod-systemy/do-500-hrn`
    );
  });

  test(`pod landings use product offers on every page in ${locale}`, async (t) => {
    withBase(t);
    const listed = (category) => {
      const { id, attributes } = card(2364);
      return [
        {
          id,
          attributes: {
            ...attributes,
            discount: 10,
            compositeId: "2364-pod-sistema-vaporesso-eco-nano-2-night-dark",
            category: { data: { attributes: { name: category } } },
            type: { data: { attributes: { slugType: "pod-systemy" } } },
            previewImage: {
              data: { attributes: { url: "https://cdn.example/item.webp" } }
            }
          }
        }
      ];
    };
    const itemList = async (section, slug, category, searchParams = {}) => {
      const { page = "1" } = searchParams;
      const tree = await loadLanding(
        page === "1" ? 1 : 49,
        false,
        listed(category)
      )
        .catalogLandingRoute(section, slug)
        .Page(request(locale, searchParams));
      const html = renderToStaticMarkup(tree);
      const scripts = [
        ...html.matchAll(
          /<script type="application\/ld\+json">(.*?)<\/script>/g
        )
      ].map(([, json]) => JSON.parse(json));
      if (slug === "rivne") {
        assert.equal(
          scripts.some((data) => data["@type"] === "FAQPage"),
          page === "1" ||
            Boolean(searchParams.sort || searchParams["brand.slug.in"])
        );
      }
      const lists = scripts.filter((data) => data["@type"] === "ItemList");
      assert.ok(lists.length <= 1);
      return lists[0];
    };
    for (const [section, slug] of [
      ["pod", "do-500-hrn"],
      ["cartridge", "0-6-om"]
    ]) {
      const list = await itemList(section, slug, "pod");
      assert.equal(list.itemListElement[0].item.offers.price, 630);
    }
    assert.equal(
      (await itemList("hookah", "kalyany-do-1500-hrn", "hookah"))?.["@type"],
      "ItemList"
    );
    for (const params of [
      {},
      { page: "2" },
      { page: "2", sort: "cheap" },
      { page: "2", "brand.slug.in": "vaporesso" }
    ]) {
      const list = await itemList("pod", "rivne", "pod", params);
      assert.equal(list.numberOfItems, 1);
      const [entry] = list.itemListElement;
      assert.equal(entry.position, params.page ? 49 : 1);
      assert.equal(entry.item["@type"], "Product");
      assert.equal(entry.item.offers.price, 630);
      assert.equal(
        entry.item.url,
        `${BASE}/${locale}/pod/pod-systemy/vaporesso/2364-pod-sistema-vaporesso-eco-nano-2-night-dark`
      );
    }
  });

  test(`pod city pages are indexable with texts and products in ${locale}`, async (t) => {
    withBase(t);
    for (const city of CITIES) {
      const empty = loadLanding(0).catalogLandingRoute("pod", city);
      assert.deepEqual(
        (await empty.generateMetadata(request(locale))).robots,
        { index: false, follow: true },
        city
      );
      const route = loadLanding(5, true).catalogLandingRoute("pod", city);
      const metadata = await route.generateMetadata(request(locale));
      if (!registry.getCatalogLandingMessages(messages[locale], "pod", city)) {
        assert.equal(metadata.robots.index, false, city);
        await assert.rejects(
          route.Page(request(locale)),
          (error) => error === NOT_FOUND
        );
        continue;
      }
      assert.equal(metadata.robots, undefined, city);
      assert.equal(
        metadata.alternates.canonical,
        `${BASE}/${locale}/pod/pod-systemy/${city}`
      );
      assert.ok(await route.Page(request(locale)), city);
    }
  });
}

test("the sitemap lists pod landings and pod city pages that show products", async (t) => {
  const sitemap = createLoader({})(
    resolve(src, "app/sitemapCatalogLandings.ts")
  ).default;
  const previous = process.env.NEXT_PUBLIC_BASE_URL;
  process.env.NEXT_PUBLIC_BASE_URL = BASE;
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_BASE_URL;
    else process.env.NEXT_PUBLIC_BASE_URL = previous;
  });
  const totals = {
    "pod/pod-systemy/do-500-hrn": 1,
    "pod/pod-systemy/z-ekranom": 0,
    "pod/pod-systemy/kyiv": 1,
    "pod/pod-systemy/lviv": 0
  };
  const index = { uk: new Map(), ru: new Map() };
  const urls = sitemap(index, { uk: totals, ru: totals }).map(
    ({ url }) => new URL(url).pathname
  );
  assert.ok(urls.includes("/uk/pod/pod-systemy/do-500-hrn"));
  assert.ok(urls.includes("/ru/pod/pod-systemy/do-500-hrn"));
  assert.ok(!urls.some((url) => url.includes("z-ekranom")));
  for (const locale of LOCALES)
    assert.ok(urls.includes(`/${locale}/pod/pod-systemy/kyiv`), locale);
  assert.ok(!urls.some((url) => url.includes("pod-systemy/lviv")));
});

test("the cartridge type page has no city menu, since cartridges have no city pages", async () => {
  const links = createLoader({
    "next-intl/server": { getMessages: async ({ locale }) => messages[locale] }
  })(resolve(src, "lib/landingCityLinks.ts"));
  for (const locale of LOCALES) {
    assert.ok(
      await links.listingCityMenu(locale, {
        category: "pod",
        type: "pod-systemy"
      })
    );
    assert.equal(
      await links.listingCityMenu(locale, {
        category: "pod",
        type: "kartrydzhi"
      }),
      undefined
    );
  }
});
