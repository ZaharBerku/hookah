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
const { cartLineDiscount, promocodeEligibleAmount } = load(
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
  assert.doesNotMatch(aliasBlock(query, "discountProducts"), /notIn/);
});

test("the new and top pages pass the shared promo list filter", () => {
  for (const page of ["new-products", "top-products"]) {
    const source = readFileSync(
      resolve(src, `app/[locale]/${page}/page.tsx`),
      "utf8"
    );
    assert.match(source, /PROMO_LIST_FILTER/);
    assert.match(source, /defaultFilter: PROMO_LIST_FILTER|defaultFilter\b/);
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
