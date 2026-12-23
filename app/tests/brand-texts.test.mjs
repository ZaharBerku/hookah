import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runInThisContext } from "node:vm";
import ts from "typescript";

import { checkAccessoryFaq } from "./support/accessory-faq.mjs";
import { adviseFacts } from "./support/advisories.mjs";
import { createLoader } from "./support/load-tsx.mjs";

const src = fileURLToPath(new URL("../src/", import.meta.url));
const require = createRequire(import.meta.url);

const messages = Object.fromEntries(
  ["uk", "ru"].map((locale) => [
    locale,
    JSON.parse(
      readFileSync(
        new URL(`../messages/${locale}.json`, import.meta.url),
        "utf8"
      )
    )
  ])
);

const lookup = (tree, path) =>
  path
    .split(".")
    .reduce(
      (node, key) =>
        node !== null && typeof node === "object" ? node[key] : undefined,
      tree
    );

const intl = {
  getMessages: async ({ locale }) => messages[locale],
  getTranslations: async ({ locale, namespace }) => {
    if (
      namespace.startsWith("Accessory.Types.") &&
      namespace.endsWith(".Brands")
    )
      return require("next-intl").createTranslator({
        locale,
        namespace,
        messages: messages[locale]
      });
    const t = (key, values = {}) => {
      const message = lookup(messages[locale], `${namespace}.${key}`);
      if (typeof message !== "string") return `${namespace}.${key}`;
      return message.replace(/\{(\w+)\}/g, (_, name) => values[name] ?? "");
    };
    t.raw = (key) => lookup(messages[locale], `${namespace}.${key}`);
    return t;
  }
};

const load = (file, mocks = {}) => {
  const filename = resolve(src, file);
  const loaded = { exports: {} };
  const localRequire = (specifier) => {
    if (Object.hasOwn(mocks, specifier)) return mocks[specifier];
    if (specifier.startsWith("@/")) {
      return load(`${specifier.slice(2)}.ts`, mocks);
    }
    return require(specifier);
  };
  const { outputText } = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true
    }
  });
  runInThisContext(`(function(require,module,exports){${outputText}\n})`, {
    filename
  })(localRequire, loaded, loaded.exports);
  return loaded.exports;
};

const { listingTypeTitle } = createLoader({ "next-intl/server": intl })(
  resolve(src, "lib/requireListingType.ts")
);

const SectionFAQ = () => null;
const BrandPage = () => null;
const brandQuery = (name, slug) => async () => ({
  loading: false,
  data: { brands: { data: [{ attributes: { name, slug, logo: null } }] } }
});

const sampleList = { products: [], pagination: { total: 9 } };
const loadHookahBrandPage = (
  name,
  slug,
  { server, price = null, priceReads = [], overrides = {} } = {}
) =>
  load("app/[locale]/hookah/[brand]/page.tsx", {
    "next-intl/server": intl,
    "@/componets/molecules/Head": { Head: () => null },
    "@/componets/molecules/Breadcrumb": { Breadcrumb: () => null },
    "@/componets/organisms/SectionFAQ": { SectionFAQ },
    "@/componets/organisms/SiblingBrands": { SiblingBrands: () => null },
    "@/componets/pages/BrandPage": { BrandPage },
    "@/query/brand": { GET_BRAND_BY_SLUG_QUERY: {} },
    "@/lib/listPageText": {
      isLaterListPage: () => false,
      listPageHeading: async (_l, _s, heading) => heading,
      listPageText: async (_l, _s, texts) => texts
    },
    "@/lib/listingRobots": {
      getListingSnapshot: async () => ({ list: sampleList, robots: undefined })
    },
    "@/lib/listingFilter": { listingFilter: async () => ({}) },
    "@/lib/productList": {
      canonicalListPage: () => 1,
      getInitialProductList: async () => ({ products: [] })
    },
    "@/lib/server": server ?? {
      cachedQuery: brandQuery(name, slug),
      getCachedQuery: brandQuery(name, slug)
    },
    "@/utils/helpers": { getLocale: ({ locale }) => locale },
    "@/utils/helpers/replaceS3WithCDN": { replaceS3WithCDN: (url) => url },
    "@/utils/seo/alternates": { buildAlternates: () => ({}) },
    "@/utils/types": { Category: { HOOKAH: "hookah" } },
    "@/lib/categoryPrice": {
      getCategoryMinPrice: async (...args) => {
        priceReads.push(args);
        return price;
      },
      getCategoryPriceRange: async () =>
        price === null ? null : { min: price, max: null }
    },
    ...overrides
  });

const loadAccessoryBrandPage = (name, slug) =>
  load("app/[locale]/accessory/[type]/[brand]/page.tsx", {
    "next-intl/server": intl,
    "next/navigation": {
      notFound: () => {
        throw new Error("notFound");
      }
    },
    "@/componets/molecules/Head": { Head: () => null },
    "@/componets/molecules/Breadcrumb": { Breadcrumb: () => null },
    "@/componets/organisms/SectionFAQ": { SectionFAQ },
    "@/componets/organisms/SiblingBrands": { SiblingBrands: () => null },
    "@/componets/pages/BrandPage": { BrandPage: () => null },
    "@/query/brand": { GET_BRAND_BY_SLUG_QUERY: {} },
    "@/lib/listPageText": {
      isLaterListPage: () => false,
      listPageHeading: async (_l, _s, heading) => heading,
      listPageText: async (_l, _s, texts) => texts
    },
    "@/lib/listingRobots": {
      getListingSnapshot: async () => ({ list: sampleList, robots: undefined })
    },
    "@/lib/brandSubtypeHome": { brandSubtypeHome: async () => undefined },
    "@/lib/categoryPrice": { getCategoryPriceRange: async () => null },
    "@/lib/listingIntro": { listingIntro: async () => undefined },
    "@/lib/listingFilter": { listingFilter: async () => ({}) },
    "@/lib/productList": {
      canonicalListPage: () => 1,
      getInitialProductList: async () => ({ products: [] })
    },
    "@/lib/requireListingType": {
      requireListingType: async () => {},
      listingTypeTitle
    },
    "@/lib/server": { cachedQuery: brandQuery(name, slug) },
    "@/utils/helpers": {
      getLocale: ({ locale }) => locale,
      checkImageFormat: () => undefined
    },
    "@/utils/helpers/replaceS3WithCDN": { replaceS3WithCDN: (url) => url },
    "@/utils/seo/alternates": { buildAlternates: () => ({}) },
    "@/utils/seo/breadcrumbs": { getBreadcrumbProps: async () => ({}) },
    "@/utils/types": { Category: { ACCESSORY: "accessory" } }
  });

const rendersFaq = (tree) =>
  JSON.stringify(tree, (key, value) =>
    value === SectionFAQ ? "SectionFAQ" : value
  ).includes('"SectionFAQ"');

test("pickBrandTexts reads a brand's title and FAQ and returns null without them", () => {
  const { pickBrandTexts } = load("lib/brandTexts.ts", {
    "next-intl/server": intl
  });
  const coal = pickBrandTexts(messages.uk, "Coal.Brands.yahya");
  assert.equal(coal.title, messages.uk.Coal.Brands.yahya.Metadata.title);
  assert.ok(coal.faq.length > 0);
  const gramm = pickBrandTexts(messages.uk, "Hookah.Brands.gramm");
  assert.equal(gramm.title, undefined);
  assert.ok(gramm.faq.length > 0);
  assert.equal(
    pickBrandTexts(messages.uk, "Hookah.Brands.no-such-brand"),
    null
  );
});

const labelOf = (node) => {
  if (node === null || typeof node !== "object") return undefined;
  if (node.type === BrandPage) return node.props.label;
  for (const child of [node.props?.children].flat()) {
    const label = labelOf(child);
    if (label !== undefined) return label;
  }
  return undefined;
};

const generatedDescription = (locale, heading) =>
  locale === "uk"
    ? `${heading}. У цьому розділі Hookah Store 9 позицій. Відправляємо з Києва Новою поштою по всій Україні.`
    : `${heading}. В этом разделе Hookah Store 9 позиций. Отправляем заказы из Киева Новой почтой по всей Украине.`;

for (const locale of ["uk", "ru"]) {
  const uk = locale === "uk";
  for (const [type, expected] of [
    [
      "koshyky-dlia-vuhillia",
      uk
        ? "Кошики Hornet для вугілля. Діаметр Silver — 13 см, Small — 14 см, Classic — 15,5 см, Big — 17,5 см. Є також велика матова модель із нержавіючої сталі."
        : "Корзины Hornet для угля. Диаметр Silver — 13 см, Small — 14 см, Classic — 15,5 см, Big — 17,5 см. Есть также большая матовая модель из нержавеющей стали."
    ],
    [
      "rozpaliuvachi-dlia-vuhillia",
      uk
        ? "Плитки Hornet на 450 і 600 Вт, змінний ТЕН для Boko 3.0 Lite та акумуляторний пилосос для попелу й розкурювання кальяну."
        : "Плитки Hornet на 450 и 600 Вт, сменный ТЭН для Boko 3.0 Lite и аккумуляторный пылесос для пепла и раскуривания кальяна."
    ],
    [
      "sumky-dlia-kalianu",
      uk
        ? "Сумки Hornet Small і Big із внутрішніми перегородками та рюкзак Eco-leather із плечовими лямками. Габарити вказано для кожної моделі."
        : "Сумки Hornet Small и Big с внутренними перегородками и рюкзак Eco-leather с плечевыми лямками. Габариты указаны для каждой модели."
    ]
  ]) {
    test(`${locale} preserves the Hornet select branch for ${type}`, async () => {
      const meta = await loadAccessoryBrandPage(
        "Hornet",
        "hornet"
      ).generateMetadata({
        params: { locale, type, brand: "hornet" },
        searchParams: {}
      });
      assert.equal(meta.description, expected);
      assert.equal(meta.openGraph.description, expected);
      assert.equal(meta.twitter.description, expected);
    });
  }
  test(`${locale} maps hyphens to underscores for ICU slug selectors`, async () => {
    const meta = await loadAccessoryBrandPage(
      "Schmand Weg",
      "schmand-weg"
    ).generateMetadata({
      params: {
        locale,
        type: "shchitky-ta-ochyshchuvachi",
        brand: "schmand-weg"
      },
      searchParams: {}
    });
    assert.equal(
      meta.description,
      uk
        ? "Порошковий очищувач Schmand Weg для скляних виробів. Продається в банці з кришкою, артикул постачальника 89184."
        : "Порошковый очиститель Schmand Weg для стеклянных изделий. Продаётся в банке с крышкой, артикул поставщика 89184."
    );
  });
  test(`${locale} replaces a short select branch and ignores generic fallback copy`, async () => {
    for (const [type, brand, name, heading] of [
      [
        "shchitky-ta-ochyshchuvachi",
        "aroma",
        "AROMA",
        uk ? "Щітки та очищувачі AROMA" : "Щётки и очистители AROMA"
      ],
      [
        "mundshtuki",
        "another",
        "Another",
        uk ? "Мундштуки Another для кальяну" : "Мундштуки Another для кальяна"
      ],
      [
        "mundshtuki",
        "mr-tip",
        "Mr. Tip",
        uk ? "Мундштуки Mr. Tip для кальяну" : "Мундштуки Mr. Tip для кальяна"
      ]
    ]) {
      const meta = await loadAccessoryBrandPage(name, brand).generateMetadata({
        params: { locale, type, brand },
        searchParams: {}
      });
      assert.equal(meta.description, generatedDescription(locale, heading));
    }
  });
  test(`${locale} names what an unwritten brand page sells in its title`, async () => {
    const meta = await loadAccessoryBrandPage(
      "Mr. Tip",
      "mr-tip"
    ).generateMetadata({
      params: { locale, type: "mundshtuki", brand: "mr-tip" },
      searchParams: {}
    });
    assert.equal(
      meta.title,
      uk
        ? "Мундштуки Mr. Tip для кальяну — купити | Hookah Store"
        : "Мундштуки Mr. Tip для кальяна — купить | Hookah Store"
    );
  });
  test(`${locale} opens a generated lighter description with the brand phrase`, async () => {
    const meta = await loadAccessoryBrandPage(
      "Storm Hookah",
      "storm"
    ).generateMetadata({
      params: { locale, type: "rozpaliuvachi-dlia-vuhillia", brand: "storm" },
      searchParams: {}
    });
    assert.equal(
      meta.description,
      generatedDescription(
        locale,
        uk
          ? "Розпалювачі Storm Hookah для вугілля"
          : "Разжигатели Storm Hookah для угля"
      )
    );
  });
}

const HOOKAH_BRAND = {
  uk: {
    heading: (brand, kind = "Кальяни") => `${kind} ${brand}`,
    title: (brand, kind = "Кальяни") =>
      `${kind} ${brand} — купити | Hookah Store`,
    priced: (brand, price, kind = "Кальяни") =>
      `${kind} ${brand} — купити, ціни від ${price} грн | Hookah Store`
  },
  ru: {
    heading: (brand, kind = "Кальяны") => `${kind} ${brand}`,
    title: (brand, kind = "Кальяны") =>
      `${kind} ${brand} — купить | Hookah Store`,
    priced: (brand, price, kind = "Кальяны") =>
      `${kind} ${brand} — купить, цены от ${price} грн | Hookah Store`
  }
};

const kindOf = (locale, slug) => messages[locale].Hookah.Brands[slug]?.kind;
const aliasOf = (locale, slug) => messages[locale].Hookah.Brands[slug]?.alias;

const NAMED_BRAND = {
  uk: { buy: "купити", from: "від", kind: "Кальяни" },
  ru: { buy: "купить", from: "от", kind: "Кальяны" }
};
const namedTitle = (locale, slug, brand, price) => {
  const { buy, from, kind } = NAMED_BRAND[locale];
  const head = `${brand} (${aliasOf(locale, slug)}): ${(
    kindOf(locale, slug) ?? kind
  ).toLocaleLowerCase(locale)} — ${buy}`;
  const priced = `${head} ${from} ${price} грн | Hookah Store`;
  return price !== undefined && priced.length <= 65
    ? priced
    : `${head} | Hookah Store`;
};

test("a hookah brand without written texts or an in-stock price gets the plain template title and no FAQ", async () => {
  const priceReads = [];
  const page = loadHookahBrandPage("New Brand", "new-brand", { priceReads });
  for (const locale of ["uk", "ru"]) {
    const params = { locale, brand: "new-brand" };
    const tree = await page.default({ params, searchParams: {} });
    assert.equal(rendersFaq(tree), false);
    assert.equal(labelOf(tree), HOOKAH_BRAND[locale].heading("New Brand"));
    const metadata = await page.generateMetadata({ params, searchParams: {} });
    assert.equal(metadata.title, HOOKAH_BRAND[locale].title("New Brand"));
    assert.equal(metadata.openGraph.title, metadata.title);
    assert.equal(
      metadata.description,
      generatedDescription(locale, HOOKAH_BRAND[locale].heading("New Brand"))
    );
  }
  assert.deepEqual(priceReads, [
    ["hookah", "new-brand", undefined, { withShafts: false }],
    ["hookah", "new-brand", undefined, { withShafts: false }]
  ]);
});

test("a hookah brand title quotes the lowest in-stock price in whole hryvnias", async () => {
  for (const [name, slug, price, quoted] of [
    ["YAHYA", "yahya", 2900, "2900"],
    ["Karma", "karma", 4150.6, "4150"]
  ]) {
    const page = loadHookahBrandPage(name, slug, { price });
    for (const locale of ["uk", "ru"]) {
      const params = { locale, brand: slug };
      const metadata = await page.generateMetadata({
        params,
        searchParams: {}
      });
      const kind = kindOf(locale, slug);
      const alias = aliasOf(locale, slug);
      assert.equal(
        metadata.title,
        alias
          ? namedTitle(locale, slug, name, quoted)
          : HOOKAH_BRAND[locale].priced(name, quoted, kind)
      );
      assert.equal(
        metadata.description,
        messages[locale].Hookah.Brands[slug].Metadata.description
      );
      const tree = await page.default({ params, searchParams: {} });
      assert.equal(
        labelOf(tree),
        HOOKAH_BRAND[locale].heading(alias ? `${name} (${alias})` : name, kind)
      );
    }
  }
});

const introOf = (node) => {
  if (node === null || typeof node !== "object") return undefined;
  if (node.type === BrandPage) return node.props.intro;
  for (const child of [node.props?.children].flat()) {
    const intro = introOf(child);
    if (intro !== undefined) return intro;
  }
  return undefined;
};

test("a hookah brand that sells shafts counts them in its price and shows its intro on page 1 only", async () => {
  const priceReads = [];
  const page = loadHookahBrandPage("Karma", "karma", {
    price: 6040,
    priceReads,
    overrides: {
      "@/lib/listPageText": {
        isLaterListPage: (searchParams) => Number(searchParams?.page) > 1,
        listPageHeading: async (_l, _s, heading) => heading,
        listPageText: async (_l, _s, texts) => texts
      }
    }
  });
  for (const locale of ["uk", "ru"]) {
    const params = { locale, brand: "karma" };
    const metadata = await page.generateMetadata({ params, searchParams: {} });
    assert.ok(metadata.title.startsWith("Karma ("), metadata.title);
    const first = await page.default({ params, searchParams: {} });
    assert.match(introOf(first), / 6040 грн\.$/);
    assert.doesNotMatch(introOf(first), /\{min\}/);
    const second = await page.default({ params, searchParams: { page: "2" } });
    assert.equal(introOf(second), undefined);
  }
  assert.ok(priceReads.length > 0);
  for (const read of priceReads) {
    assert.deepEqual(read, [
      "hookah",
      "karma",
      undefined,
      { withShafts: true }
    ]);
  }
});

test("a hookah brand intro drops its price sentence when no price can be read", async () => {
  const page = loadHookahBrandPage("YAHYA", "yahya");
  for (const locale of ["uk", "ru"]) {
    const intro = introOf(
      await page.default({
        params: { locale, brand: "yahya" },
        searchParams: {}
      })
    );
    assert.equal(intro, messages[locale].Hookah.Brands.yahya.intro[0]);
  }
});

test("a written heading does not replace the hookah brand H1", async (t) => {
  const originals = ["uk", "ru"].map(
    (locale) => messages[locale].Hookah.Brands.aroma.heading
  );
  t.after(() =>
    ["uk", "ru"].forEach((locale, index) => {
      if (originals[index] === undefined)
        delete messages[locale].Hookah.Brands.aroma.heading;
      else messages[locale].Hookah.Brands.aroma.heading = originals[index];
    })
  );
  const page = loadHookahBrandPage("AROMA", "aroma", { price: 3100 });
  for (const locale of ["uk", "ru"]) {
    messages[locale].Hookah.Brands.aroma.heading = "Written heading";
    const tree = await page.default({
      params: { locale, brand: "aroma" },
      searchParams: {}
    });
    assert.equal(
      labelOf(tree),
      HOOKAH_BRAND[locale].heading("AROMA", kindOf(locale, "aroma"))
    );
  }
});

test("page 2 of a hookah brand repeats its unpriced heading", async () => {
  const productList = {
    canonicalListPage: (searchParams) => Number(searchParams?.page ?? 1),
    getInitialProductList: async () => ({ products: [] })
  };
  const overrides = {
    "@/lib/listPageText": load("lib/listPageText.ts", {
      "next-intl/server": intl,
      "@/lib/productList": productList,
      "@/utils/seo/alternates": { buildAlternates: () => ({}) }
    }),
    "@/lib/productList": productList
  };
  const priced = loadHookahBrandPage("Karma", "karma", {
    price: 900,
    overrides
  });
  const unpriced = loadHookahBrandPage("Karma", "karma", { overrides });
  for (const [locale, suffix] of [
    ["uk", "— стор. 2"],
    ["ru", "— стр. 2"]
  ]) {
    const request = {
      params: { locale, brand: "karma" },
      searchParams: { page: "2" }
    };
    const paged = `${
      locale === "uk"
        ? "Шахти та кальяни Karma (Карма)"
        : "Шахты и кальяны Karma (Карма)"
    } ${suffix} | Hookah Store`;
    assert.equal((await priced.generateMetadata(request)).title, paged);
    assert.equal((await unpriced.generateMetadata(request)).title, paged);
  }
});

test("the hookah page for the store's own brand is named unbranded and kept out of the index", async () => {
  const priceReads = [];
  const page = loadHookahBrandPage("Hookah Store", "hookah-store", {
    price: 500,
    priceReads,
    overrides: {
      "@/lib/listingRobots": {
        getListingSnapshot: async () => assert.fail("Unexpected unbranded read")
      }
    }
  });
  for (const locale of ["uk", "ru"]) {
    const params = { locale, brand: "hookah-store" };
    const tree = await page.default({ params, searchParams: {} });
    const unbranded = messages[locale].Unbranded.name;
    assert.match(JSON.stringify(tree), new RegExp(`"label":"${unbranded}"`));
    assert.doesNotMatch(JSON.stringify(tree), /Hookah Store/);
    const metadata = await page.generateMetadata({ params, searchParams: {} });
    assert.equal(
      metadata.title,
      HOOKAH_BRAND[locale].title(messages[locale].Unbranded.inline)
    );
    assert.deepEqual(metadata.robots, { index: false, follow: true });
    assert.equal(
      metadata.description,
      locale === "uk"
        ? "Без бренду. Ціну й наявність вказано в картці кожного товару. Доставка Новою поштою з Києва."
        : "Без бренда. Цена и наличие указаны в карточке каждого товара. Доставка Новой почтой из Киева."
    );
  }
  assert.deepEqual(priceReads, []);
});

test("the Aroma brand page keeps its written FAQ under the template title", async () => {
  const page = loadHookahBrandPage("AROMA", "aroma", { price: 3100 });
  for (const locale of ["uk", "ru"]) {
    const params = { locale, brand: "aroma" };
    assert.equal(
      rendersFaq(await page.default({ params, searchParams: {} })),
      true
    );
    const metadata = await page.generateMetadata({ params, searchParams: {} });
    assert.equal(
      metadata.title,
      HOOKAH_BRAND[locale].priced("AROMA", "3100", kindOf(locale, "aroma"))
    );
    assert.equal(
      metadata.description,
      generatedDescription(
        locale,
        HOOKAH_BRAND[locale].heading("AROMA", kindOf(locale, "aroma"))
      )
    );
  }
});

test("new hookah brands use localized descriptions without requiring a logo", async () => {
  for (const locale of ["uk", "ru"]) {
    for (const brand of ["storm", "amotion", "moze", "adalya"]) {
      const page = loadHookahBrandPage(brand, brand);
      const metadata = await page.generateMetadata({
        params: { locale, brand },
        searchParams: {}
      });
      assert.equal(
        metadata.description,
        brand === "moze" && locale === "ru"
          ? generatedDescription(locale, "Кальяны и шахты moze")
          : messages[locale].Hookah.Brands[brand].Metadata.description
      );
      assert.deepEqual(metadata.openGraph.images, []);
      assert.deepEqual(metadata.twitter.images, []);
      assert.ok(!Object.hasOwn(metadata.twitter, "card"));
    }
  }
});

test("a hookah brand without a logo shares the canonical preview", async () => {
  const url = "https://cdn.test/7.webp";
  const previewImage = { data: { attributes: { url } } };
  const list = {
    ...sampleList,
    products: [{ attributes: { name: "Moze Breeze Two", previewImage } }]
  };
  const page = loadHookahBrandPage("Moze", "moze", {
    overrides: {
      "@/lib/listingRobots": {
        getListingSnapshot: async () => ({ list, robots: undefined })
      }
    }
  });
  const meta = await page.generateMetadata({
    params: { locale: "uk", brand: "moze" },
    searchParams: {}
  });
  assert.deepEqual(meta.openGraph.images, [{ url }]);
  assert.deepEqual(meta.twitter.images, meta.openGraph.images);
  const ru = await page.generateMetadata({
    params: { locale: "ru", brand: "moze" },
    searchParams: {}
  });
  assert.equal(
    ru.description,
    "Кальяны и шахты Moze. В этом разделе Hookah Store 9 позиций, в том числе «Moze Breeze Two». Отправляем заказы из Киева Новой почтой по всей Украине."
  );
  assert.equal(ru.openGraph.description, ru.description);
  assert.equal(ru.twitter.description, ru.description);
  assert.deepEqual(ru.twitter.images, [{ url }]);
});

test("every brand in the sitemap has a title and FAQ in both languages", () => {
  const entries = load("app/sitemapBrands.ts", {
    "@/utils/seo/sitemapLastmod": {
      listingEntry: (_index, locale, path) => ({ locale, path })
    }
  }).default({});
  assert.ok(entries.some(({ path }) => path === "hookah/aroma"));
  for (const { locale, path } of entries) {
    const [category, brand] = path.split("/");
    const namespace = `${category[0].toUpperCase()}${category.slice(1)}.Brands.${brand}`;
    const texts = lookup(messages[locale], namespace);
    assert.equal(
      typeof texts?.Metadata?.title,
      category === "hookah" ? "undefined" : "string",
      `${locale} ${namespace}`
    );
    assert.ok(
      Array.isArray(texts?.faq) && texts.faq.length > 0,
      `${locale} ${namespace}`
    );
  }
});

test("every written type brand has a title and FAQ in both languages", () => {
  for (const locale of ["uk", "ru"]) {
    const types = [
      messages[locale].Coal.Brands,
      ...Object.values(messages[locale].Accessory.Types).flatMap(
        ({ Brands, Subtypes }) => [
          Brands ?? {},
          ...Object.values(Subtypes ?? {}).map(({ Brands }) => Brands ?? {})
        ]
      )
    ];
    for (const brands of types) {
      for (const [slug, texts] of Object.entries(brands)) {
        if (slug === "description") continue;
        assert.ok(
          typeof texts.Metadata?.title === "string" &&
            texts.Metadata.title.trim(),
          slug
        );
        assert.ok(Array.isArray(texts.faq) && texts.faq.length > 0, slug);
      }
    }
  }
});

test("unbranded hoses have their own texts with a heading and a short FAQ", () => {
  for (const locale of ["uk", "ru"]) {
    const brands = messages[locale].Accessory.Types.shlangi.Brands;
    const texts = brands["hookah-store"];
    assert.ok(texts.Metadata.title.trim() && texts.Metadata.description.trim());
    assert.ok(texts.heading.trim());
    checkAccessoryFaq(texts.faq, locale, "shlangi", "hookah-store");
    for (const { title, subtitle } of texts.faq) {
      assert.ok(title.trim() && subtitle.trim());
    }
    const titles = Object.entries(brands)
      .filter(([slug]) => slug !== "description")
      .map(([, brand]) => brand.Metadata.title);
    assert.equal(new Set(titles).size, titles.length);
  }
});

test("hose brands have matching menu links and localized texts", () => {
  const brands = [
    ["yahya", "YAHYA"],
    ["hornet", "Hornet"],
    ["kaya", "Kaya"],
    ["amy", "AMY"],
    ["embery", "Embery"],
    ["storm", "Storm"],
    ["2x2-hookah", "2x2"]
  ];
  const path = "accessory/shlangi";
  for (const locale of ["uk", "ru"]) {
    const catalog = messages[locale];
    const accessories = catalog.Nav.menu.find(
      ({ link }) => link === "/accessory"
    );
    const tongsIndex = accessories.list.findIndex(
      ({ link }) => link === "/accessory/shhipczi"
    );
    const hoses = accessories.list[tongsIndex + 1];
    assert.equal(hoses.link, `/${path}`);
    assert.deepEqual(hoses.list, [
      {
        name: catalog.Accessory.Types.shlangi.Subtypes["z-oholodzhuvachem"]
          .name,
        link: `/${path}/z-oholodzhuvachem`
      },
      ...brands.map(([slug, name]) => ({ name, link: `/${path}/${slug}` }))
    ]);
    const texts = catalog.Accessory.Types.shlangi.Brands;
    assert.deepEqual(
      Object.keys(texts)
        .filter((key) => key !== "description" && key !== "hookah-store")
        .sort(),
      brands.map(([slug]) => slug).sort()
    );
    assert.match(texts.description, /\{name\}/);

    for (const [slug, name] of brands) {
      const brand = texts[slug];
      assert.ok(brand.Metadata.title.includes(name));
      assert.ok(brand.title.includes(name));
      checkAccessoryFaq(brand.faq, locale, "shlangi", slug);
      for (const item of brand.faq) {
        assert.ok(item.title.trim());
        assert.ok(item.subtitle.trim());
      }
    }
    assert.equal(
      new Set(brands.map(([slug]) => texts[slug].Metadata.title)).size,
      brands.length
    );
    const faqs = brands.flatMap(([slug]) => texts[slug].faq);
    assert.equal(new Set(faqs.map(({ title }) => title)).size, faqs.length);
    assert.equal(
      new Set(faqs.map(({ subtitle }) => subtitle)).size,
      faqs.length
    );
  }
});

test("accessory descriptions replace unverified fixed prices and generic copy", async () => {
  for (const locale of ["uk", "ru"]) {
    const kalaudi = messages[locale].Accessory.Types.kalaudi.Brands;
    const kaloud = await loadAccessoryBrandPage(
      "Kaloud",
      "kaloud"
    ).generateMetadata({
      params: { locale, type: "kalaudi", brand: "kaloud" },
      searchParams: {}
    });
    assert.deepEqual(kaloud.twitter.images, []);
    assert.ok(!Object.hasOwn(kaloud.twitter, "card"));
    assert.equal(kaloud.title, kalaudi.kaloud.Metadata.title);
    assert.equal(
      kaloud.description,
      generatedDescription(
        locale,
        locale === "uk"
          ? "Калауд Kaloud (калуд) для кальяну"
          : "Калауд Kaloud (калуд) для кальяна"
      )
    );
    assert.equal(kaloud.openGraph.description, kaloud.description);

    const yahya = await loadAccessoryBrandPage(
      "Yahya",
      "yahya"
    ).generateMetadata({
      params: { locale, type: "kalaudi", brand: "yahya" },
      searchParams: {}
    });
    assert.equal(yahya.title, kalaudi.yahya.Metadata.title);
    assert.equal(
      yahya.description,
      generatedDescription(
        locale,
        locale === "uk"
          ? "Калауди Yahya для кальяну"
          : "Калауды Yahya для кальяна"
      )
    );
  }
});

test("the Kaloud brand page targets the калуд and калауд queries", () => {
  for (const locale of ["uk", "ru"]) {
    const { title, description } =
      messages[locale].Accessory.Types.kalaudi.Brands.kaloud.Metadata;
    assert.ok(title.endsWith(" | Hookah Store"));
    assert.ok(title.length <= 60, title);
    assert.ok(description.length >= 140 && description.length <= 160);
    const text = `${title} ${description}`.toLowerCase();
    assert.equal(text.match(/калуд/g)?.length, 1);
    assert.match(text, /калауд/);
    assert.match(text, /kaloud lotus/);
  }
});

test("a brand page and its metadata read the brand under one cache key in either locale", async () => {
  const reads = [];
  const record = (name) => async (request) => {
    reads.push(JSON.stringify([name, request]));
    return brandQuery("AROMA", "aroma")();
  };
  const page = loadHookahBrandPage("AROMA", "aroma", {
    server: {
      cachedQuery: record("cachedQuery"),
      getCachedQuery: record("getCachedQuery")
    }
  });
  for (const locale of ["uk", "ru"]) {
    const params = { locale, brand: "aroma" };
    await page.default({ params, searchParams: {} });
    await page.generateMetadata({ params, searchParams: {} });
  }
  assert.equal(reads.length, 4);
  assert.equal(new Set(reads).size, 1, reads.join("\n"));
});

test("a brand without written texts is titled with its type so sibling listings differ", async () => {
  const { getBrandTexts } = load("lib/brandTexts.ts", {
    "next-intl/server": intl
  });
  for (const [locale, verb] of [
    ["uk", "купити"],
    ["ru", "купить"]
  ]) {
    const plain = await getBrandTexts(locale, "Missing.Brand", "YAHYA");
    const flasks = await getBrandTexts(locale, "Missing.Brand", "YAHYA", "A");
    const hoses = await getBrandTexts(locale, "Missing.Brand", "YAHYA", "B");
    assert.equal(plain.title, `YAHYA — ${verb} | Hookah Store`);
    assert.equal(flasks.title, `A YAHYA — ${verb} | Hookah Store`);
    assert.notEqual(flasks.title, hoses.title);
    assert.equal(flasks.hasFaq, false);
  }
});

test("a fallback brand title puts the brand after the plural type, in sentence case", async () => {
  const { brandInContext, getBrandTexts } = load("lib/brandTexts.ts", {
    "next-intl/server": intl
  });
  assert.equal(
    brandInContext("Чаші для кальяну", "Karma", "для"),
    "Чаші Karma для кальяну"
  );
  assert.equal(
    brandInContext("Горіхове Вугілля Для Кальяну", "MIND", "для"),
    "Горіхове вугілля MIND для кальяну"
  );
  assert.equal(
    brandInContext("Щітки та очищувачі", "Storm", "для"),
    "Щітки та очищувачі Storm"
  );
  for (const [locale, type, expected] of [
    [
      "uk",
      "inshi-aksesuary-dlia-kalianu",
      "Інші аксесуари YAHYA для кальяну — купити | Hookah Store"
    ],
    [
      "ru",
      "inshi-aksesuary-dlia-kalianu",
      "Другие аксессуары YAHYA для кальяна — купить | Hookah Store"
    ]
  ]) {
    const { title } = await getBrandTexts(
      locale,
      "Missing.Brand",
      "YAHYA",
      messages[locale].Accessory.Types[type].title
    );
    assert.equal(title, expected);
    assert.ok(title.length <= 65, title);
  }
});

const writtenBrandTitles = (locale) => {
  const titles = [];
  const walk = (node, path) => {
    for (const [key, value] of Object.entries(node ?? {})) {
      if (!value || typeof value !== "object") continue;
      if (key === "Brands") {
        for (const [slug, brand] of Object.entries(value))
          if (typeof brand?.Metadata?.title === "string")
            titles.push([`${path}${key}.${slug}`, brand.Metadata.title]);
      } else walk(value, `${path}${key}.`);
    }
  };
  walk(messages[locale], "");
  return titles;
};

const typeTitles = (node) =>
  Object.values(node ?? {}).flatMap((entry) => [
    entry?.title,
    ...typeTitles(entry?.Subtypes)
  ]);

const typeNounStems = new Set(
  ["uk", "ru"].flatMap((locale) => {
    const typePhrases = (node) =>
      typeof node === "string"
        ? [node]
        : Object.values(node).flatMap(typePhrases);
    const phrases = [
      ...typePhrases(messages[locale].ProductSeo.types),
      ...["Accessory", "Coal", "Bong"].flatMap((namespace) =>
        typeTitles(messages[locale][namespace].Types)
      )
    ];
    return phrases
      .filter((phrase) => typeof phrase === "string")
      .flatMap((phrase) => phrase.match(/\p{Script=Cyrillic}{4,}/gu) ?? [])
      .map((word) => {
        const lower = word.toLocaleLowerCase();
        return lower.slice(0, Math.min(5, lower.length - 1));
      });
  })
);

const capitalizedTypeNoun = (title) => {
  const head = title.replace(/ \| Hookah Store$/, "").replace(/\([^)]*\)/g, "");
  return (
    Array.from(
      head.matchAll(/(?<=\p{Script=Cyrillic} )\p{Lu}\p{Script=Cyrillic}+/gu),
      ([word]) => word
    ).find((word) => {
      const lower = word.toLocaleLowerCase();
      return Array.from(typeNounStems).some((stem) => lower.startsWith(stem));
    }) ?? null
  );
};

test("the Title Case guard flags only capitalized type nouns", () => {
  for (const title of [
    "Кокосове вугілля Coaleco з Індонезії | Hookah Store",
    "Колби Україна для кальяну | Hookah Store",
    "Запальнички Torch для запалювання вугілля | Hookah Store",
    "Шахти Gipsy (Джипсі) для кальяну — купити | Hookah Store"
  ])
    assert.equal(capitalizedTypeNoun(title), null, title);
  assert.equal(
    capitalizedTypeNoun("Чаші Для Кальяну Oblako | Hookah Store"),
    "Кальяну"
  );
  assert.equal(
    capitalizedTypeNoun("Кокосове Вугілля Coaleco | Hookah Store"),
    "Вугілля"
  );
});

const FACT_CHECK = [/^(Купити|Купить)(?=\s)/gu];

test("written brand titles follow the fallback form, not the old keyword list", () => {
  for (const locale of ["uk", "ru"]) {
    const titles = writtenBrandTitles(locale);
    assert.ok(titles.length > 150, `${locale} ${titles.length}`);
    for (const [key, title] of titles) {
      const label = `${locale} ${key}: ${title}`;
      adviseFacts(`${locale} ${key}`, title, FACT_CHECK);
      assert.doesNotMatch(title, / - /, label);
      assert.equal(capitalizedTypeNoun(title), null, `Title Case: ${label}`);
    }
  }
});

test("a shaft brand is titled and headed by what it sells", async () => {
  const page = loadHookahBrandPage("Gipsy", "gipsy", { price: 1800 });
  for (const [locale, kind] of [
    ["uk", "Шахти"],
    ["ru", "Шахты"]
  ]) {
    assert.equal(kindOf(locale, "gipsy"), kind);
    const params = { locale, brand: "gipsy" };
    const metadata = await page.generateMetadata({ params, searchParams: {} });
    assert.equal(
      metadata.title,
      HOOKAH_BRAND[locale].priced("Gipsy", "1800", kind)
    );
    const tree = await page.default({ params, searchParams: {} });
    assert.equal(labelOf(tree), `${kind} Gipsy`);
    assert.equal(rendersFaq(tree), true);
  }
});

test("a hookah brand title drops the price rather than run past 65 characters", async () => {
  const page = loadHookahBrandPage("2x2 Hookah", "2x2-hookah", { price: 4000 });
  for (const locale of ["uk", "ru"]) {
    const kind = kindOf(locale, "2x2-hookah");
    const metadata = await page.generateMetadata({
      params: { locale, brand: "2x2-hookah" },
      searchParams: {}
    });
    assert.ok(
      HOOKAH_BRAND[locale].priced("2x2 Hookah", "4000", kind).length > 65
    );
    assert.equal(
      metadata.title,
      HOOKAH_BRAND[locale].title("2x2 Hookah", kind)
    );
  }
});

test("hookah brand kinds are written in both languages, ru without Ukrainian letters", () => {
  const kinds = (locale) =>
    Object.fromEntries(
      Object.entries(messages[locale].Hookah.Brands)
        .filter(([, texts]) => texts?.kind)
        .map(([slug, texts]) => [slug, texts.kind])
    );
  assert.deepEqual(Object.keys(kinds("ru")), Object.keys(kinds("uk")));
  assert.doesNotMatch(JSON.stringify(kinds("ru")), /[іїєґІЇЄҐ]/);
});

test("the store's own accessory brand is named unbranded in its title", async () => {
  const page = loadAccessoryBrandPage("Hookah Store", "hookah-store");
  for (const locale of ["uk", "ru"]) {
    const metadata = await page.generateMetadata({
      params: { locale, type: "kalaudi", brand: "hookah-store" },
      searchParams: {}
    });
    assert.ok(
      metadata.title.includes(messages[locale].Unbranded.inline),
      metadata.title
    );
    assert.doesNotMatch(metadata.title, /Hookah Store (для|—)/);
  }
});

test("coal brand titles take the same form in both languages", () => {
  const uk = messages.uk.Coal.Brands;
  const ru = messages.ru.Coal.Brands;
  for (const slug of Object.keys(uk).filter((key) => key !== "description")) {
    const ukTitle = uk[slug].Metadata.title;
    const ruTitle = ru[slug].Metadata.title;
    assert.equal(
      ukTitle.includes("для кальяну"),
      ruTitle.includes("для кальяна"),
      `${ukTitle} / ${ruTitle}`
    );
    assert.equal(ukTitle.includes(" — купити"), ruTitle.includes(" — купить"));
  }
});

test("a named hookah brand title keeps its alias and drops a price that would push it past 65 characters", async () => {
  const cases = [
    [
      "YAHYA",
      "yahya",
      2900,
      "uk",
      "YAHYA (Яха): кальяни — купити від 2900 грн | Hookah Store"
    ],
    [
      "YAHYA",
      "yahya",
      2900,
      "ru",
      "YAHYA (Яха): кальяны — купить от 2900 грн | Hookah Store"
    ],
    [
      "Karma",
      "karma",
      6040,
      "uk",
      "Karma (Карма): шахти та кальяни — купити | Hookah Store"
    ],
    [
      "Karma",
      "karma",
      6040,
      "ru",
      "Karma (Карма): шахты и кальяны — купить | Hookah Store"
    ],
    [
      "Totem",
      "totem",
      4750,
      "uk",
      "Totem (Тотем): шахти та кальяни — купити | Hookah Store"
    ]
  ];
  for (const [name, slug, price, locale, expected] of cases) {
    const page = loadHookahBrandPage(name, slug, { price });
    const metadata = await page.generateMetadata({
      params: { locale, brand: slug },
      searchParams: {}
    });
    assert.equal(metadata.title, expected);
  }
});
