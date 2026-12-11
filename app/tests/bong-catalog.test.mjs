import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { legacyRedirects } from "../redirects.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const { getPathMatch } = appRequire(
  "next/dist/shared/lib/router/utils/path-match"
);

const load = createLoader({});
const lib = (path) => load(resolve(src, path));

const relation = (attributes) => ({ data: { attributes } });
const product = ({
  category = "bong",
  type = "bonhy",
  brand = "storm-hookah",
  compositeId = "12-ufo"
} = {}) => ({
  compositeId,
  category: relation({ name: category }),
  type: type ? relation({ slugType: type }) : { data: null },
  brand: relation({ slug: brand, name: "Storm Hookah" })
});

const PATH = ["bong", "bonhy", "storm-hookah", "12-ufo"];

test("the catalog categories include bong", () => {
  const { CATALOG_CATEGORIES } = lib("utils/catalog/categories.ts");
  assert.deepEqual(
    [...CATALOG_CATEGORIES],
    ["hookah", "tobacco", "coal", "accessory", "bong", "pod"]
  );
  assert.equal(lib("utils/types/enum.ts").Category.BONG, "bong");
});

test("coal, accessory and bong have their own listing namespace", () => {
  const { listingNamespace } = lib("utils/catalog/categories.ts");
  assert.equal(listingNamespace("coal"), "Coal");
  assert.equal(listingNamespace("accessory"), "Accessory");
  assert.equal(listingNamespace("bong"), "Bong");
  for (const category of ["hookah", "tobacco", "cola", "toString", ""]) {
    assert.equal(listingNamespace(category), undefined, category);
  }
});

test("a bong product path includes its type", () => {
  const { getProductPath } = lib("utils/seo/productPath.ts");
  assert.deepEqual(getProductPath(product()), PATH);
  assert.equal(getProductPath(product({ type: null })), undefined);
});

test("bong product URLs are four segments deep", () => {
  const { parseProductUrl, isProductPath } = lib("utils/seo/productRoute.ts");
  assert.deepEqual(parseProductUrl("/uk/bong/bonhy/storm-hookah/12-ufo"), {
    locale: "uk",
    path: PATH
  });
  assert.equal(parseProductUrl("/uk/bong/bonhy/12-ufo"), undefined);
  assert.equal(
    isProductPath(["bong", "hryndery", "storm-hookah", "12-ufo"]),
    true
  );
});

test("wrong bong and accessory URLs redirect to the bong path", () => {
  const { productRedirectPath } = lib("utils/seo/productRoute.ts");
  assert.equal(
    productRedirectPath(
      { locale: "uk", path: ["bong", "hryndery", "x", "12-ufo"] },
      PATH,
      "?a=1"
    ),
    "/uk/bong/bonhy/storm-hookah/12-ufo?a=1"
  );
  assert.equal(
    productRedirectPath(
      { locale: "uk", path: ["accessory", "chasha", "x", "12-ufo"] },
      PATH
    ),
    "/uk/bong/bonhy/storm-hookah/12-ufo"
  );
});

test("a bong route read from the CMS keeps its four segments", async () => {
  const route = { compositeId: "12-ufo", number: 12, path: PATH };
  const requests = [];
  const { readProductRoute, sourcePath } = createLoader({
    "@/lib/server": {
      fetchCatalogData: async (query, variables) => {
        requests.push({
          operation: query.definitions[0].name.value,
          variables
        });
        return { productRoute: { exact: route, byNumber: route } };
      }
    }
  })(resolve(src, "lib/productRouteSource.ts"));
  assert.deepEqual(sourcePath(await readProductRoute("uk", "12-ufo")), PATH);
  assert.deepEqual(requests, [
    {
      operation: "GetProductRoute",
      variables: { locale: "uk", compositeId: "12-ufo" }
    }
  ]);
});

test("a wrong bong type or brand segment redirects permanently to the CMS path", async (t) => {
  const { NextRequest } = appRequire("next/server");
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const lookups = [];
  let answer = { path: PATH, current: true };
  globalThis.fetch = async (url) => {
    lookups.push(new URL(String(url)).pathname);
    return Response.json(answer);
  };
  const { productRedirect } = createLoader({})(
    resolve(src, "lib/productRedirect.ts")
  );
  const request = (path) =>
    productRedirect(
      new NextRequest(`https://store.example${path}`, {
        headers: { "sec-fetch-dest": "document" }
      })
    );
  for (const path of [
    "/uk/bong/hryndery/storm-hookah/12-ufo",
    "/uk/bong/bonhy/other-brand/12-ufo",
    "/uk/accessory/chasha/storm-hookah/12-ufo"
  ]) {
    const response = await request(`${path}?utm_source=x`);
    assert.equal(response?.status, 308, path);
    assert.equal(
      response.headers.get("location"),
      "https://store.example/uk/bong/bonhy/storm-hookah/12-ufo?utm_source=x",
      path
    );
  }
  assert.equal(await request("/uk/bong/bonhy/storm-hookah/12-ufo"), undefined);
  assert.ok(lookups.every((path) => path === "/api/product-path/uk/12-ufo"));

  answer = { path: ["bong", "storm-hookah", "12-ufo"], current: true };
  assert.equal(
    await request("/uk/bong/hryndery/storm-hookah/12-ufo"),
    undefined
  );
});

test("companion and compatible part rows link bong products by their four-segment URL", async () => {
  const row = {
    name: "Storm Glass",
    inStock: true,
    imageUrl: null,
    compositeId: "12-ufo",
    category: "bong",
    brandSlug: "storm-hookah",
    typeSlug: "bonhy",
    fit: "exact",
    price: 1200,
    discount: null
  };
  const loader = createLoader({
    "@/lib/server": {
      cachedQuery: async ({ query }) => ({
        data: {
          [query.definitions[0].selectionSet.selections[0].name.value]: [row]
        }
      })
    }
  });
  const { loadCompanionProducts } = loader(
    resolve(src, "lib/companionProducts.ts")
  );
  const { loadCompatibleParts } = loader(
    resolve(src, "lib/compatibleParts.ts")
  );
  for (const locale of ["uk", "ru"]) {
    const href = `/${locale}/bong/bonhy/storm-hookah/12-ufo`;
    assert.deepEqual(
      (await loadCompanionProducts("1-x", locale)).map((item) => item.href),
      [href]
    );
    assert.deepEqual(
      (await loadCompatibleParts("1-x", locale)).map((item) => item.href),
      [href]
    );
  }
});

test("bong pages filter brands by the bong category", () => {
  const { brandFiltersForPage, filterPageCategory } = lib(
    "utils/catalog/filterBrands.ts"
  );
  assert.equal(filterPageCategory("/bong"), "bong");
  assert.deepEqual(brandFiltersForPage("/bong/bonhy", "bonhy"), {
    products: {
      category: { name: { eq: "bong" } },
      type: { slugType: { eq: "bonhy" } }
    }
  });
});

test("bong descriptions link the brand and type but not the hub", () => {
  const { getDescriptionLinkTargets, linkDescriptionHtml } = lib(
    "utils/seo/descriptionLinks.ts"
  );
  for (const locale of ["uk", "ru"]) {
    const hrefs = getDescriptionLinkTargets(locale, product()).map(
      ({ href }) => href
    );
    assert.ok(hrefs.includes(`/${locale}/bong/bonhy/storm-hookah`), locale);
    assert.ok(hrefs.includes(`/${locale}/bong/bonhy`), locale);
    assert.equal(hrefs.includes(`/${locale}/bong`), false, locale);
  }
  assert.deepEqual(
    getDescriptionLinkTargets("uk", product({ type: "trubky" })),
    []
  );
  for (const [locale, type, text] of [
    ["uk", "bonhy", "Бонги"],
    ["ru", "bonhy", "бонгов"],
    ["uk", "hryndery", "Гриндери"],
    ["ru", "hryndery", "Гриндеры"]
  ]) {
    const html = linkDescriptionHtml(
      `<p>${text}</p>`,
      getDescriptionLinkTargets(locale, product({ type }))
    );
    assert.equal(
      html,
      `<p><a href="/${locale}/bong/${type}">${text}</a></p>`,
      `${locale} ${type}`
    );
  }
});

test("bong descriptions link only the bong's own pages", () => {
  const { getDescriptionLinkTargets, linkDescriptionHtml } = lib(
    "utils/seo/descriptionLinks.ts"
  );
  for (const [locale, text] of [
    ["uk", "Бонг Storm Hookah із колбою та мундштуком, вугілля не потрібне."],
    ["ru", "Бонг Storm Hookah с колбой и мундштуком, уголь не нужен."]
  ]) {
    const targets = getDescriptionLinkTargets(locale, product());
    assert.deepEqual(
      targets.map(({ href }) => href),
      [`/${locale}/bong/bonhy/storm-hookah`, `/${locale}/bong/bonhy`],
      locale
    );
    const html = linkDescriptionHtml(`<p>${text}</p>`, targets);
    assert.doesNotMatch(html, /\/(accessory|coal)\//, locale);
    assert.match(
      html,
      new RegExp(
        `<a href="/${locale}/bong/bonhy/storm-hookah">Storm Hookah</a>`
      ),
      locale
    );
  }
});

test("hookah accessory descriptions still link related accessories", () => {
  const { getDescriptionLinkTargets, linkDescriptionHtml } = lib(
    "utils/seo/descriptionLinks.ts"
  );
  for (const [locale, category, type, text] of [
    ["uk", "accessory", "chasha", "Чаша з колбою та мундштуком."],
    ["ru", "accessory", "chasha", "Чаша с колбой и мундштуком."],
    ["uk", "hookah", null, "Кальян із колбою та мундштуком."]
  ]) {
    const html = linkDescriptionHtml(
      `<p>${text}</p>`,
      getDescriptionLinkTargets(locale, product({ category, type }))
    );
    assert.match(html, new RegExp(`href="/${locale}/accessory/kolbi"`), text);
    assert.match(
      html,
      new RegExp(`href="/${locale}/accessory/mundshtuki"`),
      text
    );
  }
});

test("other products get no bong links", () => {
  const { getDescriptionLinkTargets } = lib("utils/seo/descriptionLinks.ts");
  const targets = getDescriptionLinkTargets(
    "uk",
    product({ category: "hookah", type: null })
  );
  assert.ok(targets.length > 0);
  assert.deepEqual(
    targets.filter(({ href }) => href.includes("/bong")),
    []
  );
});

test("a bong trail takes its names from the menu", async () => {
  const rawKeys = [];
  const { getBreadcrumbProps } = createLoader({
    "next-intl/server": {
      getTranslations: async () =>
        Object.assign((key) => key, {
          raw: (key) => {
            rawKeys.push(key);
            return [{ name: "Bongs", link: "/bong" }];
          }
        })
    }
  })(resolve(src, "utils/seo/breadcrumbs.ts"));
  const { items } = await getBreadcrumbProps("uk", [{ slug: "bong" }]);
  assert.deepEqual(rawKeys, ["menu"]);
  assert.deepEqual(items[1], { name: "Bongs", path: "/uk/bong" });
});

const sitemapUrls = (stubs, products) => {
  const { default: sitemapTypes } = createLoader(stubs)(
    resolve(src, "app/sitemapTypes.ts")
  );
  return sitemapTypes(
    { uk: new Map(), ru: new Map() },
    products.map((attributes) => ({ attributes }))
  ).map(({ url }) => new URL(url).pathname);
};

test("bong products never produce accessory sitemap entries", () => {
  assert.deepEqual(
    sitemapUrls({}, [product()]).filter((url) => url.includes("/accessory/")),
    []
  );
});

test("bong sitemap entries need type texts, brand entries brand texts", () => {
  const messages = {
    Accessory: { Types: { bonhy: { title: "wrong namespace" } } },
    Bong: {
      Types: {
        bonhy: { title: "t", Brands: { description: "d" } },
        hryndery: { title: "t" }
      }
    }
  };
  const urls = sitemapUrls(
    {
      "../../messages/uk.json": messages,
      "../../messages/ru.json": messages
    },
    [
      product(),
      product({ type: "hryndery", compositeId: "13-mill" }),
      product({ type: "trubky", compositeId: "14-pipe" })
    ]
  );
  assert.deepEqual(urls.sort(), [
    "/ru/bong/bonhy",
    "/ru/bong/bonhy/storm-hookah",
    "/ru/bong/hryndery",
    "/uk/bong/bonhy",
    "/uk/bong/bonhy/storm-hookah",
    "/uk/bong/hryndery"
  ]);
});

test("locale-less bong paths redirect to the uk locale", () => {
  const route = legacyRedirects.find(
    ({ source }) =>
      source.startsWith("/:section") &&
      getPathMatch(source)("/bong/bonhy") !== false
  );
  assert.equal(route?.destination, "/uk/:section/:path*");
});

test("the bottom nav takes its catalog sections from the shared list", () => {
  const source = readFileSync(
    resolve(src, "componets/molecules/BottomNav/index.tsx"),
    "utf8"
  );
  assert.match(
    source,
    /import \{ CATALOG_CATEGORIES \} from "@\/utils\/catalog\/categories";/
  );
  assert.match(source, /CATALOG_CATEGORIES[^;]*\.includes\(\s*section\s*\)/);
});
