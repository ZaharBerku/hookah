import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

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

const { priceTableRows, priceTableMonth } = createLoader({})(
  resolve(src, "utils/catalog/priceTable.ts")
);

const relation = (attributes) => ({ data: { attributes } });
const coal = (id, overrides = {}) => ({
  id: String(id),
  attributes: {
    name: `Coal ${id}`,
    compositeId: `${id}-coal-${id}`,
    price: 100 * id,
    discount: 0,
    numberOf: 5,
    category: relation({ name: "coal" }),
    type: relation({ slugType: "kokosove" }),
    brand: relation({ name: "Panda", slug: "panda" }),
    ...overrides
  }
});

test("price rows keep the first five in-stock products with their shop price and page", () => {
  const rows = priceTableRows("uk", [
    coal(1),
    coal(2, { numberOf: 0 }),
    coal(3, { discount: 10 }),
    coal(4, { brand: relation({ name: "No slug" }) }),
    coal(5, { price: 0 }),
    coal(6),
    coal(7),
    coal(8),
    coal(9)
  ]);
  assert.deepEqual(rows, [
    { name: "Coal 1", href: "/uk/coal/kokosove/panda/1-coal-1", price: 100 },
    { name: "Coal 3", href: "/uk/coal/kokosove/panda/3-coal-3", price: 270 },
    { name: "Coal 6", href: "/uk/coal/kokosove/panda/6-coal-6", price: 600 },
    { name: "Coal 7", href: "/uk/coal/kokosove/panda/7-coal-7", price: 700 },
    { name: "Coal 8", href: "/uk/coal/kokosove/panda/8-coal-8", price: 800 }
  ]);
  assert.equal(
    priceTableRows("ru", [coal(1)]).length,
    0,
    "a single product is no comparison"
  );
  assert.equal(
    priceTableRows("ru", [coal(1), coal(2, { numberOf: 0 })]).length,
    0
  );
  assert.deepEqual(priceTableRows("ru", null), []);
  assert.equal(
    priceTableRows("ru", [coal(1), coal(2)])[0].href,
    "/ru/coal/kokosove/panda/1-coal-1"
  );
});

test("the table month is the current Kyiv month in the page language", () => {
  const date = new Date("2026-12-13T10:00:00Z");
  assert.equal(priceTableMonth("uk", date), "грудень 2026");
  assert.equal(priceTableMonth("ru", date), "декабрь 2026");
  const newYearInKyiv = new Date("2026-12-31T22:30:00Z");
  assert.equal(priceTableMonth("uk", newYearInKyiv), "січень 2027");
  assert.equal(priceTableMonth("ru", newYearInKyiv), "январь 2027");
});

const stub = (name) => {
  const component = () => null;
  Object.defineProperty(component, "name", { value: name });
  return component;
};
const Null = () => null;
const SectionText = stub("SectionText");
const PriceTable = stub("PriceTable");
const ProductsPage = stub("ProductsPage");
const barrel = () =>
  new Proxy(
    {},
    { get: (_, name) => (name === "__esModule" ? undefined : Null) }
  );

const POPULAR = ["likes:desc", "createdAt:desc"];
const connection = (data, total = data.length) => ({
  data,
  meta: { pagination: { page: 1, pageSize: 24, pageCount: 4, total } }
});

const loadCoalRoute = (file, requests, { price = 50 } = {}) =>
  createLoader({
    "@/componets/atoms": barrel(),
    "@/componets/molecules": barrel(),
    "@/componets/organisms": barrel(),
    "@/componets/pages": barrel(),
    "@/componets/molecules/Head": { Head: Null },
    "@/componets/molecules/Breadcrumb": { Breadcrumb: Null },
    "@/componets/organisms/SectionFAQ": { SectionFAQ: Null },
    "@/componets/organisms/SectionText": { SectionText },
    "@/componets/organisms/PriceTable": { PriceTable },
    "@/componets/organisms/SectionArticles": { SectionArticles: Null },
    "@/componets/organisms/BrandLinks": { BrandLinks: Null },
    "@/componets/pages/ProductsPage": { ProductsPage },
    "next-intl/server": {
      getMessages: async ({ locale }) => messages[locale],
      getTranslations: async ({ locale, namespace }) =>
        createTranslator({ locale, namespace, messages: messages[locale] })
    },
    "next/navigation": {
      notFound: () => {
        throw new Error("NEXT_NOT_FOUND");
      }
    },
    "@/lib/server": {
      cachedQuery: async ({ variables = {} }) => {
        requests.push(variables);
        const popular =
          JSON.stringify(variables.sort) === JSON.stringify(POPULAR);
        return {
          data: {
            products: connection(
              popular ? [1, 2, 3, 4, 5, 6].map((id) => coal(id)) : [coal(9)],
              80
            ),
            counted: connection([], 0),
            types: { data: [] },
            brands: { data: [] },
            cheapest: { data: price ? [{ attributes: { price } }] : [] },
            discounted: { data: [] },
            priciest: { data: [] },
            priciestDiscounted: { data: [] }
          }
        };
      },
      getCachedQuery: async () => ({
        data: { types: { data: [] }, brands: { data: [] } },
        loading: false
      })
    },
    "@/lib/categoryTypes": {
      getPopulatedCategoryTypes: async () => ({
        data: { types: { data: [] } },
        loading: false
      })
    }
  })(resolve(src, file));

const elements = (tree) =>
  [tree?.props?.children].flat(Infinity).filter(Boolean);

for (const locale of LOCALES) {
  test(`${locale} coal hub page 1 lists the five most liked in-stock coals with prices`, async () => {
    const requests = [];
    const route = loadCoalRoute("app/[locale]/coal/page.tsx", requests);
    const tree = await route.default({ params: { locale }, searchParams: {} });
    const text = elements(tree).find(({ type }) => type === SectionText);
    assert.ok(text);
    const table = [text.props.children]
      .flat()
      .find((child) => child?.type === PriceTable);
    assert.ok(table, "the table sits with the category texts");
    const { rows, caption, productLabel, priceLabel, formatPrice } =
      table.props;
    assert.equal(rows.length, 5);
    assert.equal(rows[0].href, `/${locale}/coal/kokosove/panda/1-coal-1`);
    const t = messages[locale].Coal.Main.priceTable;
    assert.equal(
      caption,
      t.caption
        .replace("{count}", "5")
        .replace("{month}", priceTableMonth(locale))
    );
    assert.equal(productLabel, t.product);
    assert.equal(priceLabel, t.price);
    assert.equal(formatPrice(275), "275 грн");
    assert.ok(
      requests.some(
        (variables) =>
          JSON.stringify(variables.sort) === JSON.stringify(POPULAR)
      ),
      "the rows come from the listing sorted by likes"
    );
  });

  test(`${locale} coal hub later pages read no price table`, async () => {
    const requests = [];
    const route = loadCoalRoute("app/[locale]/coal/page.tsx", requests);
    const tree = await route.default({
      params: { locale },
      searchParams: { page: "2" }
    });
    assert.equal(
      elements(tree).some(({ type }) => type === SectionText),
      false
    );
    assert.equal(
      requests.some(
        (variables) =>
          JSON.stringify(variables.sort) === JSON.stringify(POPULAR)
      ),
      false
    );
  });

  for (const type of ["gorihove", "kokosove"]) {
    test(`${locale} coal ${type} title carries the lowest in-stock price`, async () => {
      const metadata = messages[locale].Coal.Types[type].Metadata;
      const priced = await loadCoalRoute(
        "app/[locale]/coal/[type]/page.tsx",
        []
      ).generateMetadata({ params: { locale, type }, searchParams: {} });
      assert.equal(
        priced.title,
        metadata.titleWithPrice.replace("{price}", "50")
      );
      assert.equal(
        priced.description,
        metadata.descriptionWithPrice.replace("{price}", "50")
      );
      assert.ok(priced.title.length <= 65, priced.title);
      assert.match(
        priced.title,
        locale === "uk" ? / від 50 грн$/ : / от 50 грн$/
      );

      const unpriced = await loadCoalRoute(
        "app/[locale]/coal/[type]/page.tsx",
        [],
        { price: 0 }
      ).generateMetadata({ params: { locale, type }, searchParams: {} });
      assert.equal(unpriced.title, metadata.title);
      assert.equal(unpriced.description, metadata.description);
    });
  }

  test(`${locale} flask, hose and mouthpiece pages have a priced title`, () => {
    const types = messages[locale].Accessory.Types;
    const word = locale === "uk" ? "купити" : "купить";
    const from = locale === "uk" ? "від" : "от";
    for (const type of ["kolbi", "shlangi", "mundshtuki", "kalaudi"]) {
      const { titleWithPrice, descriptionWithPrice } = types[type].Metadata;
      assert.match(
        titleWithPrice,
        new RegExp(`${word}.* ${from} \\{price\\} грн`)
      );
      assert.ok(
        titleWithPrice.replace("{price}", "99999").length <= 65,
        titleWithPrice
      );
      assert.ok(
        descriptionWithPrice.replace("{price}", "99999").length <= 160,
        descriptionWithPrice
      );
    }
  });
}

test("Home copy names the store a hookah shop once or twice per language", () => {
  for (const [locale, phrase] of [
    ["uk", /кальянн(ий|ого|ому|им) магазин/gi],
    ["ru", /кальянн(ый|ого|ому|ым) магазин/gi]
  ]) {
    const { Home, Metadata } = messages[locale];
    const copy = JSON.stringify(Home);
    const count = copy.match(phrase)?.length ?? 0;
    assert.ok(count >= 1 && count <= 2, `${locale}: ${count}`);
    assert.match(
      Home.heading,
      locale === "uk" ? /^Магазин кальянів/ : /^Магазин кальянов/
    );
    assert.match(
      Metadata.title,
      locale === "uk" ? /^Магазин кальянів/ : /^Магазин кальянов/
    );
  }
});
