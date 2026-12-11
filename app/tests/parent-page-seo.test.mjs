import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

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
    hookah: "Купити кальян для дому з доставкою по Україні",
    tobacco: "Купити тютюн для кальяну: безтютюнові суміші",
    swipe: "Купити суміші Swipe (Свайп)"
  },
  ru: {
    hookah: "Купить кальян для дома с доставкой по Украине",
    tobacco: "Купить табак для кальяна: бестабачные смеси",
    swipe: "Купить смеси Swipe (Свайп)"
  }
};
const NOVA_POSHTA = { uk: "Новою поштою", ru: "Новой почтой" };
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

const priceAnswer = (price) => async () => ({
  data: {
    cheapest: { data: [{ attributes: { price, discount: 0 } }] },
    discounted: { data: [] },
    priciest: { data: [{ attributes: { price: price * 100, discount: 0 } }] },
    priciestDiscounted: { data: [] },
    brands: {
      data: [{ attributes: { name: "Swipe", logo: { data: null } } }]
    }
  }
});

const loadPage = (path, price = 100) =>
  createLoader({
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
      cachedQuery: priceAnswer(price),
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
  test(`hookah, mixes and Swipe pages say buy once in their H1, title and description in ${locale}`, async () => {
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
      assert.ok(title.endsWith(SUFFIX), title);
      assert.notEqual(title.slice(0, -SUFFIX.length), heading, key);
      assert.ok(description.length >= 120, `${key}: ${description}`);
      assert.ok(description.length <= 160, `${key}: ${description}`);
      assert.ok(description.includes(NOVA_POSHTA[locale]), key);
      for (const text of [heading, title, description]) {
        assert.equal(buyingWords(text), 1, `${key}: ${text}`);
      }
      seen[key] = { heading, title, description };
    }
    assert.equal(
      seen.hookah.title,
      `${{ uk: "Купити кальян в Україні — ціни від 599 грн, доставка", ru: "Купить кальян в Украине — цены от 599 грн, доставка" }[locale]}${SUFFIX}`
    );
    assert.match(seen.hookah.description, / 599 до 59900 грн /);
    assert.ok(seen.tobacco.title.length <= 62, seen.tobacco.title);
    assert.match(seen.tobacco.title, /120 грн/);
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
    const module = loadPage("tobacco/[brand]", 120);
    const params = { locale, brand: "darkside" };
    const tree = await module.default({ params, searchParams: {} });
    assert.equal(find(tree, BrandPage).props.label, "Swipe");
    const { description } = await module.generateMetadata({
      params,
      searchParams: {}
    });
    assert.equal(
      description,
      messages[locale].Tobacco.Brands.description.replace("{name}", "Swipe")
    );
  });
}
