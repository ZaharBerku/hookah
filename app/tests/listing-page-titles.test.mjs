import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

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
  return (key, values = {}) =>
    String(lookup(`${namespace}.${key}`)).replace(
      /\{(\w+)\}/g,
      (_, name) => values[name]
    );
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
    cheapest: { data: [{ attributes: { price: 900, discount: 0 } }] },
    discounted: { data: [] }
  }
};

const loadRoute = (route) =>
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
      cachedQuery: async () => brandAnswer,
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

      const branded = first.title.endsWith(" | Hookah Store");
      assert.match(
        third.title,
        new RegExp(` ${SUFFIX[locale]}${branded ? " \\| Hookah Store" : ""}$`)
      );
      const head = (
        branded ? first.title.replace(" | Hookah Store", "") : first.title
      ).replace(/ [—–] \p{Ll}+$/u, "");
      const fullTitle = branded
        ? `${head} ${SUFFIX[locale]} | Hookah Store`
        : `${head} ${SUFFIX[locale]}`;
      if (fullTitle.length <= 65) {
        assert.equal(third.title, fullTitle);
      } else {
        assert.ok(third.title.length <= 65);
        assert.doesNotMatch(third.title, /\d\s*…|(від|от)\s*…/);
      }
      const fullDescription = `${first.description} ${SUFFIX[locale]}`;
      if (fullDescription.length <= 160) {
        assert.equal(third.description, fullDescription);
      } else {
        assert.ok(third.description.length <= 160);
        assert.ok(third.description.endsWith(`… ${SUFFIX[locale]}`));
        assert.ok(
          first.description.startsWith(third.description.split("…")[0])
        );
      }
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
      assert.match(third.description, new RegExp(` ${SUFFIX[locale]}$`));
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

test("all localized category, subtype and brand listing texts fit page 2–99", async (t) => {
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
        for (let page = 2; page <= 99; page++) {
          const result = await metadata(route, locale, params, page);
          const label = `${locale} ${route} ${JSON.stringify(params)} page ${page}`;
          assert.ok(result.title.length <= 65, `${label}: ${result.title}`);
          assert.ok(
            result.description.length <= 160,
            `${label}: ${result.description}`
          );
          const suffix = messages[locale].Pagination.pageSuffix.replace(
            "{page}",
            page
          );
          assert.ok(result.title.includes(suffix), label);
          assert.doesNotMatch(
            result.title,
            /[—–:,]\s*…/,
            `${label}: ${result.title}`
          );
          assert.doesNotMatch(
            result.title,
            /[—–] (купити|купить) [—–]/,
            `${label}: ${result.title}`
          );
          assert.ok(result.description.endsWith(suffix), label);
          assert.equal(result.openGraph.title, result.title);
          assert.equal(result.openGraph.description, result.description);
        }
      }
    }
  }
});

test("bong hub, type and landing texts fit page 2–99", async () => {
  const { listPageText } = createLoader({
    "next-intl/server": { getTranslations }
  })(resolve(src, "lib/listPageText.ts"));
  for (const locale of ["uk", "ru"]) {
    const { Bong } = messages[locale];
    const texts = [
      ["Bong", Bong.Metadata.title, Bong.Metadata.description],
      [
        "Bong with price",
        Bong.Metadata.titleWithPrice.replace("{price}", "99999"),
        Bong.Metadata.descriptionWithPrice.replace("{price}", "99999")
      ]
    ];
    for (const [type, entry] of Object.entries(Bong.Types)) {
      texts.push([type, entry.Metadata.title, entry.Metadata.description]);
      if (entry.Metadata.titleWithPrice)
        texts.push([
          `${type} with price`,
          entry.Metadata.titleWithPrice.replace("{price}", "99999"),
          entry.Metadata.descriptionWithPrice.replace("{price}", "99999")
        ]);
      for (const [landing, node] of Object.entries(entry.Landings ?? {}))
        texts.push([
          `${type}/${landing}`,
          node.Metadata.title,
          node.Metadata.description
        ]);
    }
    assert.equal(texts.length, 2 + 7 + 1 + 10);
    for (const [key, title, description] of texts) {
      for (let page = 2; page <= 99; page++) {
        const result = await listPageText(
          locale,
          { page: String(page) },
          { title, description }
        );
        const label = `${locale} ${key} page ${page}`;
        const suffix = messages[locale].Pagination.pageSuffix.replace(
          "{page}",
          page
        );
        assert.ok(result.title.length <= 65, `${label}: ${result.title}`);
        assert.ok(
          result.description.length <= 160,
          `${label}: ${result.description}`
        );
        assert.ok(result.title.includes(suffix), label);
        assert.ok(result.description.endsWith(suffix), label);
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

test("pod hub, type and brand texts fit page 2–99", async () => {
  const { listPageText } = createLoader({
    "next-intl/server": { getTranslations }
  })(resolve(src, "lib/listPageText.ts"));
  const fill = (text) =>
    text
      .replace("{price}", "99999")
      .replace("{name}", "Под-система Elf Bar ELFX");
  for (const locale of ["uk", "ru"]) {
    const { Pod } = messages[locale];
    assert.ok(Pod?.Metadata && Pod?.Types, `${locale} Pod texts`);
    const texts = [
      ["Pod", Pod.Metadata.title, Pod.Metadata.description],
      [
        "Pod with price",
        fill(Pod.Metadata.titleWithPrice),
        fill(Pod.Metadata.descriptionWithPrice)
      ]
    ];
    for (const [type, entry] of Object.entries(Pod.Types)) {
      texts.push([type, entry.Metadata.title, entry.Metadata.description]);
      texts.push([
        `${type} brand`,
        fill(entry.Brands.Metadata.title),
        fill(entry.Brands.Metadata.description)
      ]);
    }
    assert.equal(texts.length, 2 + 2 * 2);
    for (const [key, title, description] of texts) {
      for (let page = 2; page <= 99; page++) {
        const result = await listPageText(
          locale,
          { page: String(page) },
          { title, description }
        );
        const label = `${locale} ${key} page ${page}`;
        const suffix = messages[locale].Pagination.pageSuffix.replace(
          "{page}",
          page
        );
        assert.ok(result.title.length <= 65, `${label}: ${result.title}`);
        assert.ok(
          result.description.length <= 160,
          `${label}: ${result.description}`
        );
        assert.ok(result.title.includes(suffix), label);
        assert.ok(result.description.endsWith(suffix), label);
      }
    }
  }
});

test("a later page drops the price from a title that would otherwise be cut", async () => {
  const { listPageText } = createLoader({
    "next-intl/server": {
      getTranslations:
        async () =>
        (key, { page }) =>
          `— стор. ${page}`
    },
    "@/lib/productList": {
      canonicalListPage: (searchParams) => Number(searchParams?.page ?? 1)
    },
    "@/utils/seo/alternates": {}
  })(resolve(src, "lib/listPageText.ts"));
  const long = {
    title:
      "Купити кальян в Україні — ціни від 3200 грн, доставка | Hookah Store",
    shortTitle: "Купити кальян в Україні — доставка | Hookah Store",
    description: "Опис"
  };
  assert.equal((await listPageText("uk", {}, long)).title, long.title);
  assert.equal(
    (await listPageText("uk", { page: "3" }, long)).title,
    "Купити кальян в Україні — стор. 3 | Hookah Store"
  );
  const short = {
    ...long,
    title: "Кальяни Karma — від 900 грн | Hookah Store"
  };
  assert.equal(
    (await listPageText("uk", { page: "3" }, short)).title,
    "Кальяни Karma — від 900 грн — стор. 3 | Hookah Store"
  );
  for (const [title, paged] of [
    [
      "Суміші Swipe (Свайп): 50, 100 і 250 г — купити | Hookah Store",
      "Суміші Swipe (Свайп): 50, 100 і 250 г — стор. 3 | Hookah Store"
    ],
    [
      "Чаші Lavart для кальяну — купити | Hookah Store",
      "Чаші Lavart для кальяну — стор. 3 | Hookah Store"
    ],
    [
      "Колби Gorilla Hookah (Горила) для кальяну — купити | Hookah Store",
      "Колби Gorilla Hookah (Горила)… — стор. 3 | Hookah Store"
    ],
    [
      "Кокосове вугілля AVALON 25 мм і сегменти з доставкою | Hookah Store",
      "Кокосове вугілля AVALON 25 мм… — стор. 3 | Hookah Store"
    ]
  ])
    assert.equal(
      (await listPageText("uk", { page: "3" }, { title, description: "Опис" }))
        .title,
      paged
    );
});
