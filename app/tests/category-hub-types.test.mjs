import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const { CITY_SLUGS, getCatalogLandingMessages } = createLoader({})(
  resolve(src, "utils/catalog/catalogLandings.ts")
);
const { createTranslator } = appRequire("next-intl");
const messages = Object.fromEntries(
  ["uk", "ru"].map((locale) => [
    locale,
    JSON.parse(
      readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
    )
  ])
);

for (const [category, types] of [
  ["accessory", ["kolbi", "mundshtuki", "chasha"]],
  ["coal", ["kokosove", "gorihove"]]
]) {
  test(`${category} hub only links published types and falls back if filtering fails`, async () => {
    const rows = types.map((slugType) => ({ attributes: { slugType } }));
    const populated = rows.filter((_, index) => index !== 1);
    const calls = [];
    const ProductsPage = () => null;
    const BrandLinks = () => null;
    const CityMenu = () => null;
    const SectionText = () => null;
    const brandReads = [];
    const brands = [
      { attributes: { name: "YAHYA", slug: "yahya" } },
      { attributes: { name: "No brand", slug: "hookah-store" } }
    ];
    let unavailable = false;
    const load = createLoader({
      "@/componets/molecules": { Breadcrumb: () => null, Head: () => null },
      "@/componets/organisms": {
        BrandLinks,
        CityMenu,
        SectionArticles: () => null,
        SectionFAQ: () => null,
        SectionText
      },
      "@/componets/pages": { ProductsPage },
      "@/lib/productList": {
        canonicalListPage: () => 1,
        getInitialProductList: async () => null
      },
      "@/lib/server": {
        getCachedQuery: async ({ query, variables }) => {
          assert.equal(variables.category, category);
          const operation = query.definitions.find(
            (node) => node.kind === "OperationDefinition"
          );
          if (operation.name.value === "GetBrandsBySlugType") {
            brandReads.push(variables.slugType);
            return { loading: false, data: { brands: { data: brands } } };
          }
          const filters = operation.selectionSet.selections[0].arguments.find(
            ({ name }) => name.value === "filters"
          ).value;
          const productFilter = filters.fields.find(
            ({ name }) => name.value === "products"
          );
          calls.push(Boolean(productFilter));
          if (productFilter) {
            const productFilters = Object.fromEntries(
              productFilter.value.fields.map(({ name, value }) => [
                name.value,
                value
              ])
            );
            assert.equal(
              productFilters.publishedAt.fields[0].name.value,
              "notNull"
            );
            assert.equal(
              productFilters.publishedAt.fields[0].value.value,
              true
            );
            assert.equal(
              productFilters.category.fields[0].value.fields[0].value.name
                .value,
              "category"
            );
            if (unavailable) throw new Error("Strapi unavailable");
          }
          return {
            loading: false,
            data: { types: { data: productFilter ? populated : rows } }
          };
        }
      },
      "next-intl/server": {
        getMessages: async ({ locale }) => messages[locale],
        getTranslations: async ({ locale, namespace }) =>
          createTranslator({
            locale,
            namespace,
            messages: messages[locale]
          })
      }
    })(resolve(src, `app/[locale]/${category}/page.tsx`));

    for (const locale of ["uk", "ru"]) {
      const input = { params: { locale }, searchParams: {} };
      for (const fail of [false, true]) {
        unavailable = fail;
        calls.length = 0;
        const tree = await load.default(input);
        const grid = tree.props.children.find(
          (child) => child.type === ProductsPage
        );
        assert.deepEqual(grid.props.list, fail ? rows : populated);
        assert.deepEqual(calls, fail ? [true, false] : [true]);
        if (category === "coal") {
          const section = tree.props.children.find(
            (child) => child?.type === SectionText
          );
          const menu = section.props.children.find(
            (child) => child?.type === CityMenu
          );
          assert.deepEqual(
            menu.props.links.map(({ href }) => href),
            CITY_SLUGS.filter((city) =>
              getCatalogLandingMessages(messages[locale], "coal", city)
            ).map((city) => `/${locale}/coal/${city}`)
          );
          const links = tree.props.children.find(
            (child) => child.type === BrandLinks
          );
          const shown = fail ? rows : populated;
          assert.deepEqual(
            brandReads.splice(0),
            shown.map(({ attributes }) => attributes.slugType)
          );
          assert.deepEqual(
            links.props.groups.map(({ href, brands }) => [
              href,
              brands.map((brand) => brand.href)
            ]),
            shown.map(({ attributes: { slugType } }) => [
              `/${locale}/coal/${slugType}`,
              [`/${locale}/coal/${slugType}/yahya`]
            ])
          );
        }
      }
    }
  });
}

test("a stalled product-filtered type query falls back after five seconds", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = [];
  const unfiltered = {
    loading: false,
    data: { types: { data: [{ attributes: { slugType: "chasha" } }] } }
  };
  const { getPopulatedCategoryTypes } = createLoader({
    "@/lib/server": {
      getCachedQuery: async ({ query }) => {
        calls.push(query);
        return calls.length === 1 ? new Promise(() => {}) : unfiltered;
      }
    }
  })(resolve(src, "lib/categoryTypes.ts"));
  const result = getPopulatedCategoryTypes("uk", "accessory");
  t.mock.timers.tick(4999);
  await Promise.resolve();
  assert.equal(calls.length, 1);
  t.mock.timers.tick(1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 2);
  assert.deepEqual(await result, unfiltered);
});
