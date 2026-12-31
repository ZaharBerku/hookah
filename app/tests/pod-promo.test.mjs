import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const { getOperationAST, valueFromASTUntyped } = appRequire("graphql");
const load = createLoader({});
const { GET_ALL_PRODUCTS_QUERY } = load(resolve(src, "query/schema.ts"));
const { PROMO_LIST_FILTER, DISCOUNT_LIST_FILTER, buildListFilters } = load(
  resolve(src, "utils/catalog/filters.ts")
);
const { cartLineDiscount, effectiveDiscount, promocodeEligibleAmount } = load(
  resolve(src, "utils/helpers/calculeteAmountWithDiscount.ts")
);

const matchingCategories = ({ category }) => {
  const name = category?.name;
  return ["coal", "pod", null].filter(
    (value) =>
      (!name?.notNull || value !== null) &&
      (!name?.in || name.in.includes(value)) &&
      !name?.notIn?.includes(value)
  );
};

test("all home lists include coal and pods and skip products without a category", () => {
  const { selections } = getOperationAST(GET_ALL_PRODUCTS_QUERY).selectionSet;
  for (const alias of ["topProducts", "newProducts", "discountProducts"]) {
    const field = selections.find((field) => field.alias.value === alias);
    const filters = valueFromASTUntyped(
      field.arguments.find((arg) => arg.name.value === "filters").value,
      { discountLimit: 1 }
    );
    assert.equal(filters.numberOf.gt, 0);
    assert.deepEqual(matchingCategories(filters), ["coal", "pod"], alias);
    if (alias === "discountProducts") assert.equal(filters.discount.gt, 1);
  }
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
  assert.deepEqual(matchingCategories(PROMO_LIST_FILTER), ["coal", "pod"]);
});

test("a promo listing can be narrowed to pods", () => {
  const filters = buildListFilters({
    defaultFilter: PROMO_LIST_FILTER,
    urlFilters: { category: { name: { in: ["pod"] } } }
  });
  assert.deepEqual(matchingCategories(filters), ["pod"]);
  assert.deepEqual(filters.numberOf, { gt: 0 });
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

test("pods count toward the threshold and take the discount for their category", () => {
  assert.equal(
    promocodeEligibleAmount([line("hookah", 600), line("pod", 900)], {
      hookah: { quantity: 1 },
      pod: { quantity: 1 }
    }),
    1500
  );
  assert.equal(
    cartLineDiscount(line("pod", 900, 15).attributes, promo(["pod"])),
    10
  );
  assert.equal(
    cartLineDiscount(line("pod", 900, 15).attributes, promo(["hookah"])),
    15
  );
  assert.equal(
    cartLineDiscount(line("hookah", 600).attributes, promo(["pod", "hookah"])),
    10
  );
});

test("load-more pagination builds filters through buildListFilters to preserve the stock filter", () => {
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
  assert.deepEqual(filters.numberOf, { gt: 0 });
  assert.deepEqual(matchingCategories(filters), ["coal", "pod"]);
});

test("the cart counts the full pod price toward the minimum before discounts", () => {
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
    cart.cart = [line("hookah", 600), line("pod", 900, 15)];
    cart.selectedProducts = { hookah: { quantity: 1 }, pod: { quantity: 1 } };
  });
  assert.equal(cart.amount, 1500);
  assert.equal(cart.promocodeAmount, 1500);
  assert.equal(cart.amountWithDiscount, 1365);
});

const inCategory = (name, discount) => ({
  discount,
  category: { data: { attributes: { name } } }
});

test("product discounts work across categories", () => {
  assert.equal(effectiveDiscount(inCategory("pod", 15)), 15);
  assert.equal(effectiveDiscount(inCategory("hookah", 15)), 15);
  assert.equal(effectiveDiscount(inCategory("hookah", "20")), 20);
  assert.equal(effectiveDiscount({ discount: 10 }), 10);
  assert.equal(effectiveDiscount(null), 0);
});

test("the discount page uses the shared filter and displays use the discount helper", () => {
  const page = readFileSync(
    resolve(src, "app/[locale]/discount-products/page.tsx"),
    "utf8"
  );
  assert.match(page, /defaultFilter: DISCOUNT_LIST_FILTER/);
  assert.match(page, /defaultFilter=\{DISCOUNT_LIST_FILTER\}/);
  assert.deepEqual(DISCOUNT_LIST_FILTER, {
    ...PROMO_LIST_FILTER,
    discount: { gt: 1 }
  });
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

test("product JSON-LD offers a pod at its discounted price", () => {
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
  assert.equal(offer("pod"), 850);
  assert.equal(offer("hookah"), 850);
});

test("the hub from-price includes a pod discount", async () => {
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
  assert.equal(await getCategoryMinPrice("pod"), 600);
  assert.equal(await getCategoryMinPrice("hookah"), 600);
});
