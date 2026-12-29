import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const { print } = appRequire("graphql");
const load = createLoader({});
const { GET_ALL_PRODUCTS_QUERY } = load(resolve(src, "query/schema.ts"));
const { NO_PROMO_CATEGORIES } = load(
  resolve(src, "utils/catalog/categories.ts")
);
const { PROMO_LIST_FILTER, buildListFilters } = load(
  resolve(src, "utils/catalog/filters.ts")
);
const { cartLineDiscount, effectiveDiscount, promocodeEligibleAmount } = load(
  resolve(src, "utils/helpers/calculeteAmountWithDiscount.ts")
);

const aliasBlock = (query, alias) =>
  query
    .slice(query.indexOf(`${alias}: products_connection`))
    .split("data {")[0];

test("new and top lists exclude pod while discounts stay untouched", () => {
  const query = print(GET_ALL_PRODUCTS_QUERY);
  assert.deepEqual([...NO_PROMO_CATEGORIES], ["pod"]);
  for (const alias of ["topProducts", "newProducts"]) {
    assert.match(
      aliasBlock(query, alias),
      /category: \{name: \{notIn: \["pod"\]\}\}/
    );
  }
  assert.match(
    aliasBlock(query, "discountProducts"),
    /category: \{name: \{notIn: \["pod"\]\}\}/
  );
});

test("the new and top pages pass the shared promo list filter", () => {
  for (const page of ["new-products", "top-products"]) {
    const source = readFileSync(
      resolve(src, `app/[locale]/${page}/page.tsx`),
      "utf8"
    );
    assert.match(source, /PROMO_LIST_FILTER/);
    assert.match(source, /defaultFilter: PROMO_LIST_FILTER/);
    assert.match(source, /defaultFilter=\{PROMO_LIST_FILTER\}/);
    assert.doesNotMatch(source, /const defaultFilter = \{ numberOf/);
  }
  assert.deepEqual(PROMO_LIST_FILTER, {
    numberOf: { gt: 0 },
    category: { name: { notIn: ["pod"] } }
  });
});

test("url category conditions cannot override the default exclusion", () => {
  const name = (urlFilters) =>
    buildListFilters({ defaultFilter: PROMO_LIST_FILTER, urlFilters }).category
      .name;
  assert.deepEqual(name({ category: { name: { in: ["pod"] } } }), {
    in: ["pod"],
    notIn: ["pod"]
  });
  assert.deepEqual(name({ category: { name: { notIn: [] } } }), {
    notIn: ["pod"]
  });
  assert.deepEqual(
    buildListFilters({
      category: "hookah",
      urlFilters: { category: { name: { in: ["coal"] } } }
    }),
    {
      category: { name: { in: ["coal"] } },
      type: { slugType: { eq: undefined } }
    }
  );
});

const line = (category, price, discount = 0) => ({
  attributes: {
    price,
    discount,
    compositeId: category,
    category: { data: { attributes: { name: category } } }
  }
});
const promo = (names, discount = 10) => ({
  discount,
  categories: { data: names.map((name) => ({ attributes: { name } })) }
});

test("pod lines never count toward the promocode threshold or discount", () => {
  assert.equal(
    promocodeEligibleAmount([line("hookah", 600), line("pod", 900)], {
      hookah: { quantity: 1 },
      pod: { quantity: 1 }
    }),
    600
  );
  assert.equal(
    cartLineDiscount(line("pod", 900).attributes, promo(["pod"])),
    0
  );
  assert.equal(
    cartLineDiscount(line("hookah", 600).attributes, promo(["pod", "hookah"])),
    10
  );
});

test("load-more pagination builds filters through buildListFilters so the default exclusion survives", () => {
  const source = readFileSync(
    resolve(src, "componets/pages/ProductsPage.tsx"),
    "utf8"
  );
  const body = source.slice(
    source.indexOf("const fetchPaginationProduct"),
    source.indexOf("const fetchFilterProduct")
  );
  assert.match(body, /buildListFilters\(/);
  assert.doesNotMatch(body, /\.\.\.defaultFilter/);
  assert.doesNotMatch(body, /category: \{ name: \{ eq: category/);
  const filters = buildListFilters({
    defaultFilter: PROMO_LIST_FILTER,
    urlFilters: {}
  });
  assert.deepEqual(filters.category.name.notIn, ["pod"]);
});

test("the cart store exposes the eligible amount without pod lines", () => {
  const helpers = {
    ...load(resolve(src, "utils/helpers/calculeteAmountWithDiscount.ts")),
    ...load(resolve(src, "utils/helpers/stock.ts")),
    getLocale: ({ locale }) => locale
  };
  const { Cart } = createLoader({
    "@/lib/publicGraphql": { queryPublicGraphql: async () => ({}) },
    "@/query/schema": { GET_PRODUCTS_BY_COMPOSITE_ID_QUERY: "query" },
    "@/utils/helpers": helpers,
    "@/utils/variables": {
      cookiesKeys: {},
      localStorageKeys: { cart: "cart" },
      modalNames: {}
    }
  })(resolve(src, "stores/cart.ts"));
  const cart = new Cart({ localization: { locale: "uk" }, modal: {} });
  appRequire("mobx").runInAction(() => {
    cart.cart = [line("hookah", 600), line("pod", 900)];
    cart.selectedProducts = { hookah: { quantity: 1 }, pod: { quantity: 1 } };
  });
  assert.equal(cart.amount, 1500);
  assert.equal(cart.promocodeAmount, 600);
});

const inCategory = (name, discount) => ({
  discount,
  category: { data: { attributes: { name } } }
});

test("a pod never shows a discount and other categories keep theirs", () => {
  assert.equal(effectiveDiscount(inCategory("pod", 15)), 0);
  assert.equal(effectiveDiscount(inCategory("hookah", 15)), 15);
  assert.equal(effectiveDiscount(inCategory("hookah", "20")), 20);
  assert.equal(effectiveDiscount({ discount: 10 }), 10);
  assert.equal(effectiveDiscount({ discount: 15 }, "pod"), 0);
  assert.equal(effectiveDiscount(null), 0);
});

test("the discount page filters pods out and the displays use the helper", () => {
  const page = readFileSync(
    resolve(src, "app/[locale]/discount-products/page.tsx"),
    "utf8"
  );
  assert.match(page, /\.\.\.PROMO_LIST_FILTER/);
  for (const file of [
    "componets/organisms/Card/index.tsx",
    "componets/organisms/ProductOverview/index.tsx",
    "componets/organisms/ProductActionsStickyBar/index.tsx",
    "componets/organisms/ListCartCard/index.tsx",
    "componets/molecules/MainSearch/useProductSearch.ts"
  ]) {
    assert.match(
      readFileSync(resolve(src, file), "utf8"),
      /effectiveDiscount\(/
    );
  }
});

test("product JSON-LD offers a discounted pod at its full price", () => {
  const { buildProductJsonLd } = load(
    resolve(src, "utils/seo/productJsonLd.ts")
  );
  const offer = (category) =>
    buildProductJsonLd({
      product: { compositeId: "1_1", price: 1000, ...inCategory(category, 15) },
      locale: "uk",
      name: "Item",
      description: "Text",
      url: "https://example.com/item"
    }).offers.price;
  assert.equal(offer("pod"), 1000);
  assert.equal(offer("hookah"), 850);
});

test("the hub from-price ignores a pod discount", async () => {
  const { getCategoryMinPrice } = createLoader({
    "@/lib/server": {
      cachedQuery: async () => ({
        data: {
          cheapest: { data: [{ attributes: { price: 1000, discount: 0 } }] },
          discounted: { data: [{ attributes: { price: 1200, discount: 50 } }] }
        }
      })
    }
  })(resolve(src, "lib/categoryPrice.ts"));
  assert.equal(await getCategoryMinPrice("pod"), 1000);
  assert.equal(await getCategoryMinPrice("hookah"), 600);
});
