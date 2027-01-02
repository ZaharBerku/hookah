import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { priceData, priceServer } from "./support/category-prices.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

globalThis.AsyncLocalStorage ??= AsyncLocalStorage;
const { createTranslator } = appRequire("next-intl");

const LOCALES = ["uk", "ru"];
const messages = Object.fromEntries(
  LOCALES.map((locale) => [
    locale,
    JSON.parse(
      readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
    )
  ])
);

const H1 = {
  uk: {
    hookah: "Купити кальян у Києві та Україні",
    tobacco: "Заправки для кальяну: безнікотинові суміші",
    swipe: "Купити суміші Swipe (Свайп)"
  },
  ru: {
    hookah: "Купить кальян в Киеве и Украине",
    tobacco: "Заправки для кальяна: безникотиновые смеси",
    swipe: "Купить смеси Swipe (Свайп)"
  }
};
const NOVA_POSHTA = { uk: "Новою поштою", ru: "Новой почтой" };
const KYIV = { uk: "у Києві та Україні", ru: "в Киеве и Украине" };
const KYIV_AFTER_VOWEL = { uk: "в Києві та Україні", ru: "в Киеве и Украине" };
const BUYING = /купи|купу|покупа/gi;
const SUFFIX = " | Hookah Store";

const translations = {
  getMessages: async ({ locale }) => messages[locale],
  getTranslations: async ({ locale, namespace }) =>
    createTranslator({ locale, namespace, messages: messages[locale] })
};

const Head = () => null;
const Breadcrumb = () => null;
const SectionFAQ = () => null;
const SectionText = () => null;
const SectionArticles = () => null;
const ProductsPage = () => null;
const BrandPage = () => null;

const loadPage = (path, price = 100, extraStubs = {}, calls = []) =>
  createLoader({
    ...extraStubs,
    "@/componets/molecules/Head": { Head },
    "@/componets/molecules/Breadcrumb": { Breadcrumb },
    "@/componets/organisms/SectionFAQ": { SectionFAQ },
    "@/componets/organisms/SectionText": { SectionText },
    "@/componets/organisms/SectionArticles": { SectionArticles },
    "@/componets/pages/ProductsPage": { ProductsPage },
    "@/componets/pages/BrandPage": { BrandPage },
    "next-intl/server": translations,
    "@/lib/listingRobots": { getListingRobots: async () => undefined },
    "@/lib/productList": {
      canonicalListPage: () => 1,
      getInitialProductList: async () => null
    },
    "@/lib/server": {
      ...priceServer((options) => {
        calls.push(options);
        return priceData(price, price * 100);
      }),
      cachedQuery: async () => ({
        data: {
          brands: {
            data: [{ attributes: { name: "Swipe", logo: { data: null } } }]
          }
        }
      }),
      getCachedQuery: async () => ({
        loading: false,
        data: {
          brands: {
            data: [{ attributes: { name: "Swipe", logo: { data: null } } }]
          }
        }
      })
    }
  })(resolve(src, "app/[locale]", path, "page.tsx"));

const find = (tree, type) =>
  [tree.props.children]
    .flat(Infinity)
    .filter(Boolean)
    .find((element) => element.type === type);

const buyingWords = (text) => text.match(BUYING)?.length ?? 0;

for (const locale of LOCALES) {
  test(`hookah, mixes and Swipe pages use distinct headings and buying terms in ${locale}`, async () => {
    const pages = {
      hookah: { module: loadPage("hookah", 599), view: ProductsPage },
      tobacco: { module: loadPage("tobacco", 120), view: ProductsPage },
      swipe: { module: loadPage("tobacco/[brand]", 120), view: BrandPage }
    };
    const seen = {};
    for (const [key, { module, view }] of Object.entries(pages)) {
      const params = { locale, ...(key === "swipe" && { brand: "swipe" }) };
      const tree = await module.default({ params, searchParams: {} });
      const heading = find(tree, view).props.label;
      const { title, description } = await module.generateMetadata({
        params,
        searchParams: {}
      });
      assert.equal(heading, H1[locale][key], key);
      if (key === "swipe") assert.ok(title.endsWith(SUFFIX), title);
      else assert.ok(title.length <= 65, `${key}: ${title}`);
      assert.notEqual(title.replace(SUFFIX, ""), heading, key);
      assert.ok(description.length >= 120, `${key}: ${description}`);
      assert.ok(description.length <= 160, `${key}: ${description}`);
      assert.ok(description.includes(NOVA_POSHTA[locale]), key);
      assert.equal(buyingWords(heading), key === "tobacco" ? 0 : 1, heading);
      assert.equal(buyingWords(title), key === "tobacco" ? 0 : 1, title);
      assert.equal(buyingWords(description), 1, description);
      seen[key] = { heading, title, description };
    }
    assert.equal(
      seen.hookah.title,
      {
        uk: "Купити кальян з доставкою по Україні — ціни від 599 грн",
        ru: "Купить кальян с доставкой по Украине — цены от 599 грн"
      }[locale]
    );
    assert.ok(seen.hookah.heading.endsWith(KYIV[locale]));
    assert.match(seen.hookah.description, / 599 до 59900 грн /);
    assert.ok(seen.tobacco.title.length <= 62, seen.tobacco.title);
    assert.match(seen.tobacco.title, /120 грн/);
    assert.equal(
      seen.tobacco.title,
      {
        uk: "Заправка для кальяну без нікотину замість тютюну — від 120 грн",
        ru: "Заправка для кальяна без никотина вместо табака — от 120 грн"
      }[locale]
    );
    assert.match(seen.tobacco.title, /тютюн|табак/);
    assert.match(
      seen.swipe.title,
      /^Swipe \(Свайп\): (суміші для кальяну|смеси для кальяна) — /
    );
    assert.match(
      `${seen.tobacco.title} ${seen.tobacco.description}`,
      /безтютюнов|бестабачн/
    );
    assert.match(
      `${seen.tobacco.title} ${seen.tobacco.description}`,
      /18\+|18 (років|лет)/
    );
    assert.doesNotMatch(seen.tobacco.description, /Swipe/);
    assert.match(seen.swipe.description, /50, 100 (і|и) 250 г/);
    assert.doesNotMatch(seen.swipe.description, /\d\s*грн/);
    assert.match(seen.swipe.description, /18\+/);
    for (const field of ["heading", "title", "description"]) {
      const values = Object.values(seen).map((page) => page[field]);
      assert.equal(new Set(values).size, values.length, field);
    }
  });

  test(`a tobacco brand without texts keeps its CMS name as H1 and the shared description in ${locale}`, async () => {
    const route = loadPage("tobacco/[brand]", 120);
    const params = { locale, brand: "darkside" };
    const tree = await route.default({ params, searchParams: {} });
    assert.equal(find(tree, BrandPage).props.label, "Swipe");
    const { description } = await route.generateMetadata({
      params,
      searchParams: {}
    });
    assert.equal(
      description,
      messages[locale].Tobacco.Brands.description.replace("{name}", "Swipe")
    );
  });
}

const typePageStubs = {
  "@/lib/listingFilter": {
    listingFilter: async () => ({ filterMissing: false, initialFilter: null }),
    listingFilterOrShared: async ({ page }) => ({
      page,
      filterMissing: false,
      initialFilter: null
    })
  },
  "@/lib/landingCityLinks": { listingCityMenu: async () => undefined },
  "@/lib/subtypes": { subtypeChips: async () => [] }
};

const typeTitles = {
  uk: {
    coal: "Вугілля для кальяну — купити з доставкою по Україні, від 45 грн",
    bonhy: "Бонги — купити бонг у Києві та Україні, від 1450 грн",
    chasha: "Чаші для кальяну — купити в Києві та Україні, від 250 грн"
  },
  ru: {
    coal: "Уголь для кальяна — купить с доставкой по Украине, от 45 грн",
    bonhy: "Бонги — купить бонг в Киеве и Украине, от 1450 грн",
    chasha: "Чаша для кальяна — купить чаши в Киеве и Украине, от 250 грн"
  }
};

for (const locale of LOCALES) {
  test(`bong and bowl titles name Kyiv, the coal title names Ukraine, and each carries its own price in ${locale}`, async () => {
    const pages = {
      coal: { path: "coal", price: 45, params: {} },
      bonhy: { path: "bong/[type]", price: 1450, params: { type: "bonhy" } },
      chasha: {
        path: "accessory/[type]",
        price: 250,
        params: { type: "chasha" }
      }
    };
    const texts = {};
    for (const [key, { path, price, params }] of Object.entries(pages)) {
      const calls = [];
      const route = loadPage(path, price, typePageStubs, calls);
      const { title, description } = await route.generateMetadata({
        params: { locale, ...params },
        searchParams: {}
      });
      assert.equal(title, typeTitles[locale][key]);
      assert.ok(title.length <= 65, `${key}: ${title.length}`);
      const namesKyiv =
        title.includes(KYIV[locale]) ||
        title.includes(KYIV_AFTER_VOWEL[locale]);
      // The coal hub leaves Kyiv to /coal/kyiv so the two pages stop competing.
      assert.equal(namesKyiv, key !== "coal", key);
      assert.equal(buyingWords(title), 1, title);
      assert.ok(description.length >= 120, `${key}: ${description}`);
      assert.ok(description.length <= 160, `${key}: ${description}`);
      assert.ok(description.includes(NOVA_POSHTA[locale]), key);
      const priceRead = calls.find(
        ({ variables }) => variables?.undiscountedFilters?.price
      );
      const { undiscountedFilters, discountedFilters } = priceRead.variables;
      for (const filters of [undiscountedFilters, discountedFilters]) {
        assert.deepEqual(
          filters.type,
          params.type ? { slugType: { eq: params.type } } : undefined,
          key
        );
      }
      texts[key] = { title, description };
    }
    assert.match(texts.bonhy.description, /^Купи(ти|ть) бонг /);

    const { Coal, Bong } = messages[locale];
    assert.equal(
      Coal.title,
      { uk: "Купити вугілля для кальяну", ru: "Купить уголь для кальяна" }[
        locale
      ]
    );
    assert.equal(
      Bong.Types.bonhy.title,
      { uk: "Купити бонг", ru: "Купить бонг" }[locale]
    );
    for (const heading of [Coal.title, Bong.Types.bonhy.title])
      assert.equal(buyingWords(heading), 1, heading);
  });

  test(`bong and bowl type FAQs get a heading of their own in ${locale}`, async () => {
    for (const [path, namespace, type] of [
      ["bong/[type]", "Bong", "bonhy"],
      ["accessory/[type]", "Accessory", "chasha"]
    ]) {
      const route = loadPage(path, 100, typePageStubs);
      const tree = await route.default({
        params: { locale, type },
        searchParams: {}
      });
      const entry = messages[locale][namespace].Types[type];
      const faqTitle = find(tree, SectionFAQ).props.title;
      assert.equal(faqTitle, entry.faqTitle, type);
      assert.notEqual(faqTitle, find(tree, ProductsPage).props.label, type);
    }
    assert.equal(
      messages[locale].Accessory.Types.chasha.faqTitle,
      { uk: "Як вибрати чашу для кальяну", ru: "Как выбрать чашу для кальяна" }[
        locale
      ]
    );
  });
}

const guideStubs = {
  ...typePageStubs,
  "@/lib/categoryTypes": {
    getPopulatedCategoryTypes: async () => ({
      loading: false,
      data: { types: { data: [] } }
    })
  }
};

for (const locale of LOCALES) {
  test(`the bong catalog links the dedicated type from the first paragraph in ${locale}`, async () => {
    const page = loadPage("bong", 22, guideStubs);
    const tree = await page.default({ params: { locale }, searchParams: {} });
    const { intro, label } = find(tree, ProductsPage).props;
    assert.equal(
      label,
      locale === "uk"
        ? "Бонги та аксесуари для куріння"
        : "Бонги и аксессуары для курения"
    );
    assert.ok(intro.includes(label), intro);
    const anchor = locale === "uk" ? "купити бонг" : "купить бонг";
    assert.ok(intro.includes(`[${anchor}](/${locale}/bong/bonhy)`), intro);
  });

  test(`the bong hub, pod systems and Swipe pages render their guide above the FAQ in ${locale}`, async () => {
    const m = messages[locale];
    for (const [path, params, guide] of [
      ["bong", {}, m.Bong.Main.sections],
      [
        "pod/[type]",
        { type: "pod-systemy" },
        m.Pod.Types["pod-systemy"].sections
      ],
      ["tobacco/[brand]", { brand: "swipe" }, m.Tobacco.Brands.swipe.sections]
    ]) {
      const tree = await loadPage(path, 100, guideStubs).default({
        params: { locale, ...params },
        searchParams: {}
      });
      assert.ok(guide.length > 0, path);
      const order = [tree.props.children]
        .flat(Infinity)
        .filter(Boolean)
        .map(({ type }) => type);
      assert.ok(order.indexOf(SectionText) < order.indexOf(SectionFAQ), path);
      assert.deepEqual(
        find(tree, SectionText).props.sections.slice(0, guide.length),
        guide,
        path
      );
    }
  });

  test(`the pod systems FAQ gets a heading of its own in ${locale}`, async () => {
    const tree = await loadPage("pod/[type]", 100, guideStubs).default({
      params: { locale, type: "pod-systemy" },
      searchParams: {}
    });
    const entry = messages[locale].Pod.Types["pod-systemy"];
    const faqTitle = find(tree, SectionFAQ).props.title;
    assert.equal(faqTitle, entry.faqTitle);
    assert.notEqual(faqTitle, find(tree, ProductsPage).props.label);
  });
}
