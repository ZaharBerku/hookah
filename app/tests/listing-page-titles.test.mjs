import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { priceData, priceServer } from "./support/category-prices.mjs";
import { createLoader, src } from "./support/load-tsx.mjs";

const BASE = "https://hookahstore.com.ua";
const messages = Object.fromEntries(
  ["uk", "ru"].map((locale) => [
    locale,
    JSON.parse(
      readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
    )
  ])
);

const NAMESPACES = {
  "new-products": "NewProducts",
  "top-products": "TopProducts",
  "discount-products": "DiscountProducts"
};
const own = Object.fromEntries(
  ["uk", "ru"].map((locale) => [
    locale,
    Object.fromEntries(
      Object.entries(NAMESPACES).map(([route, namespace]) => [
        route,
        messages[locale][namespace].Metadata
      ])
    )
  ])
);
const siteTitle = Object.fromEntries(
  ["uk", "ru"].map((locale) => [locale, messages[locale].Metadata.title])
);

const getTranslations = async ({ locale, namespace }) => {
  const lookup = (path) =>
    path.split(".").reduce((node, part) => node?.[part], messages[locale]);
  const t = (key, values = {}) =>
    String(lookup(`${namespace}.${key}`)).replace(
      /\{(\w+)\}/g,
      (_, name) => values[name]
    );
  t.raw = (key) => lookup(`${namespace}.${key}`);
  return t;
};

const brandAnswer = {
  data: {
    brands: {
      data: [
        {
          attributes: {
            name: "Karma",
            logo: { data: { attributes: { url: "x.png" } } }
          }
        }
      ]
    },
    products: {
      data: [
        {
          attributes: {
            name: "Karma 3.0",
            category: { data: { attributes: { name: "hookah" } } },
            brand: { data: { attributes: { name: "Karma", slug: "karma" } } }
          }
        }
      ],
      meta: {
        pagination: { page: 1, pageSize: 48, pageCount: 100, total: 4800 }
      }
    },
    counted: { meta: { pagination: { total: 0 } } },
    ...priceData(900)
  }
};

const loadRoute = (route, answer = brandAnswer) =>
  createLoader({
    "@/componets/molecules/Head": { Head: () => null },
    "@/componets/molecules/Breadcrumb": { Breadcrumb: () => null },
    "@/componets/organisms/SectionFAQ": { SectionFAQ: () => null },
    "@/componets/pages/ProductsPage": { ProductsPage: () => null },
    "@/componets/pages/BrandPage": { BrandPage: () => null },
    "@/query/brand": {},
    "next-intl/server": {
      getTranslations,
      getMessages: async ({ locale }) => messages[locale]
    },
    "@/lib/server": {
      ...priceServer(() => answer.data),
      cachedQuery: async () => answer,
      getCachedQuery: async () => ({ data: {} })
    }
  })(resolve(src, `app/[locale]/${route}/page.tsx`));

const withBase = (t) => {
  const previous = process.env.NEXT_PUBLIC_BASE_URL;
  process.env.NEXT_PUBLIC_BASE_URL = BASE;
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_BASE_URL;
    else process.env.NEXT_PUBLIC_BASE_URL = previous;
  });
};

const pageDescription = (locale, name, page) =>
  locale === "uk"
    ? `${name}: сторінка ${page} каталогу Hookah Store.`
    : `${name}: страница ${page} каталога Hookah Store.`;

const checkBrandDescription = (meta, suffix, label) => {
  assert.ok(meta.description.includes(suffix), label);
  assert.ok(
    [...meta.description.trim().replace(/\s+/g, " ")].length >= 90,
    label
  );
  assert.equal(meta.twitter.description, meta.description, label);
  assert.equal(meta.openGraph.description, meta.description, label);
};

test("a failed brand listing read does not report zero products", async () => {
  for (const locale of ["uk", "ru"]) {
    const route = loadRoute("hookah/[brand]", {
      data: { ...brandAnswer.data, products: undefined }
    });
    const meta = await route.generateMetadata({
      params: { locale, brand: "aroma" },
      searchParams: {}
    });
    assert.ok(
      meta.description.endsWith(
        locale === "uk"
          ? "Ціну й наявність вказано в картці кожного товару. Доставка Новою поштою з Києва."
          : "Цена и наличие указаны в карточке каждого товара. Доставка Новой почтой из Киева."
      )
    );
    assert.doesNotMatch(meta.description, /не вдалося|не удалось|\d+ пози/);
    assert.doesNotMatch(meta.description, /немає товарів|нет товаров/);
  }
});

test("a generated description uses the same canonical products on filtered URLs", async () => {
  for (const locale of ["uk", "ru"]) {
    const page = loadRoute("hookah/[brand]");
    const params = { locale, brand: "new-brand" };
    const first = await page.generateMetadata({ params, searchParams: {} });
    assert.match(first.description, /4800 пози/);
    assert.match(first.description, /«Karma 3.0»/);
    const filtered = await page.generateMetadata({
      params,
      searchParams: { page: "3", "brand.slug.in": "karma" }
    });
    assert.equal(filtered.description, first.description);
    assert.equal(filtered.alternates.canonical, first.alternates.canonical);
  }
});

const SUFFIX = { uk: "— стор. 3", ru: "— стр. 3" };

const metadataFor = (route, locale, searchParams, params = {}) =>
  loadRoute(route).generateMetadata({
    params: { locale, ...params },
    searchParams
  });

for (const [route, params] of [
  ["hookah", {}],
  ["hookah/[brand]", { brand: "karma" }]
]) {
  for (const locale of ["uk", "ru"]) {
    test(`${route} page 3 gets its own title and description in ${locale}`, async (t) => {
      withBase(t);
      const first = await metadataFor(route, locale, {}, params);
      const third = await metadataFor(route, locale, { page: "3" }, params);

      const name =
        route === "hookah"
          ? locale === "uk"
            ? "Кальяни"
            : "Кальяны"
          : locale === "uk"
            ? "Шахти та кальяни Karma (Карма)"
            : "Шахты и кальяны Karma (Карма)";
      assert.equal(third.title, `${name} ${SUFFIX[locale]} | Hookah Store`);
      if (params.brand) {
        checkBrandDescription(third, SUFFIX[locale], route);
        assert.ok(third.description.startsWith(`${name} ${SUFFIX[locale]}.`));
        assert.match(third.description, /4800 пози/);
      } else assert.equal(third.description, pageDescription(locale, name, 3));
      assert.equal(third.openGraph.title, third.title);
      assert.equal(third.openGraph.description, third.description);
      assert.notEqual(third.title, first.title);
      assert.notEqual(third.description, first.description);
    });

    test(`${route} keeps page 1 and filtered URLs on the base texts in ${locale}`, async (t) => {
      withBase(t);
      const first = await metadataFor(route, locale, {}, params);
      for (const searchParams of [
        { page: "1" },
        { page: "abc" },
        { page: "3", "brand.slug.in": "karma" }
      ]) {
        const metadata = await metadataFor(route, locale, searchParams, params);
        assert.equal(metadata.title, first.title, JSON.stringify(searchParams));
        assert.equal(metadata.description, first.description);
      }
      const filtered = await metadataFor(
        route,
        locale,
        { page: "3", "brand.slug.in": "karma" },
        params
      );
      assert.equal(filtered.alternates.canonical, first.alternates.canonical);
    });
  }
}

for (const [route, label] of [
  ["new-products", { uk: "Новинки", ru: "Новинки" }],
  ["top-products", { uk: "Топ товарів", ru: "Топ товаров" }],
  ["discount-products", { uk: "Акції", ru: "Акции" }]
]) {
  for (const locale of ["uk", "ru"]) {
    test(`${route} page 3 gets a numbered title, page 1 and filters get the list's own texts, in ${locale}`, async (t) => {
      withBase(t);
      const third = await metadataFor(route, locale, { page: "3" });
      assert.equal(
        third.title,
        `${label[locale]} ${SUFFIX[locale]} | Hookah Store`
      );
      assert.equal(
        third.description,
        pageDescription(locale, label[locale], 3)
      );
      assert.equal(
        third.alternates.canonical,
        `${BASE}/${locale}/${route}?page=3`
      );

      for (const searchParams of [
        {},
        { page: "1" },
        { page: "3", "price.gt": "5" }
      ]) {
        const metadata = await metadataFor(route, locale, searchParams);
        assert.equal(metadata.title, own[locale][route].title);
        assert.equal(metadata.description, own[locale][route].description);
        assert.notEqual(metadata.title, siteTitle[locale]);
      }
    });
  }
}

test("only top-products is noindex with follow enabled", async (t) => {
  withBase(t);
  for (const locale of ["uk", "ru"]) {
    for (const searchParams of [{}, { page: "3" }]) {
      const top = await metadataFor("top-products", locale, searchParams);
      assert.deepEqual(top.robots, { index: false, follow: true });
      const newest = await metadataFor("new-products", locale, searchParams);
      const discounted = await metadataFor(
        "discount-products",
        locale,
        searchParams
      );
      assert.equal(newest.robots, undefined);
      assert.equal(discounted.robots, undefined);
    }
  }
});

test("localized category, type and brand listing metadata uses the paginated format", async (t) => {
  withBase(t);
  const routes = new Map();
  const metadata = (route, locale, params, page) => {
    if (!routes.has(route)) routes.set(route, loadRoute(route));
    return routes.get(route).generateMetadata({
      params: { locale, ...params },
      searchParams: { page: String(page) }
    });
  };
  for (const locale of ["uk", "ru"]) {
    for (const category of ["Hookah", "Tobacco", "Coal", "Accessory"]) {
      const path = category.toLowerCase();
      const section = messages[locale][category];
      const cases = [[path, {}]];
      if (section.Types) {
        for (const [type, content] of Object.entries(section.Types)) {
          if (!content.Metadata) continue;
          cases.push([`${path}/[type]`, { type }]);
          const brands =
            content.Brands ?? (category === "Coal" ? section.Brands : {});
          for (const brand of Object.keys(brands).filter(
            (name) => name !== "description"
          )) {
            cases.push([`${path}/[type]/[brand]`, { type, brand }]);
          }
        }
      } else {
        for (const brand of Object.keys(section.Brands).filter(
          (name) => name !== "description"
        )) {
          cases.push([`${path}/[brand]`, { brand }]);
        }
      }
      for (const [route, params] of cases) {
        for (const page of [2, 99]) {
          const result = await metadata(route, locale, params, page);
          const label = `${locale} ${route} ${JSON.stringify(params)} page ${page}`;
          const suffix = messages[locale].Pagination.pageSuffix.replace(
            "{page}",
            page
          );
          const ending = ` ${suffix} | Hookah Store`;
          assert.ok(result.title.endsWith(ending), label);
          const name = result.title.slice(0, -ending.length);
          assert.ok(name && name !== "undefined", label);
          assert.doesNotMatch(name, /купити|купить/iu, label);
          const paginated =
            params.brand && !params.type
              ? section.Brands[params.brand]?.paginated
              : undefined;
          if (paginated) {
            assert.equal(name, paginated.title, label);
            assert.equal(
              result.description,
              `${section.Brands[params.brand].Metadata.description} ${suffix}`,
              label
            );
            assert.ok(result.description.length <= 160, label);
          } else if (params.brand && category !== "Tobacco") {
            checkBrandDescription(result, suffix, label);
          } else {
            assert.equal(
              result.description,
              pageDescription(locale, name, page),
              label
            );
          }
          assert.equal(result.openGraph.title, result.title);
          assert.equal(result.openGraph.description, result.description);
        }
      }
    }
  }
});

test("type pages priced by their own products keep the description within 160 characters", () => {
  for (const locale of ["uk", "ru"]) {
    for (const [category, types] of [
      ["Accessory", messages[locale].Accessory.Types],
      ["Bong", messages[locale].Bong.Types]
    ]) {
      for (const [type, { Metadata }] of Object.entries(types)) {
        if (!Metadata.titleWithPrice) continue;
        assert.ok(
          Metadata.descriptionWithPrice.replace("{price}", "99999").length <=
            160,
          `${locale} ${category}.${type}`
        );
      }
    }
  }
});

test("paginated text preserves the full breadcrumb name", async () => {
  const { listPageText } = createLoader({
    "next-intl/server": { getTranslations }
  })(resolve(src, "lib/listPageText.ts"));
  const base = { title: "Buy", description: "Base description" };
  const name =
    "An international brand name that exceeds the original title limit";
  const segments = [{ slug: "brand", name }];
  assert.deepEqual(await listPageText("uk", {}, base, segments), base);
  assert.deepEqual(await listPageText("uk", { page: "3" }, base, segments), {
    title: `${name} — стор. 3 | Hookah Store`,
    description: pageDescription("uk", name, 3)
  });
});
