import assert from "node:assert/strict";
import { test } from "node:test";

import { walk } from "./support/contact-form.mjs";
import { createHookRunner } from "./support/hook-runner.mjs";
import { createLoader, src } from "./support/load-tsx.mjs";

const element = (type, props) => ({ type, props });

test("desktop search inserts one selectable secret before real products only for 000", () => {
  const runner = createHookRunner();
  const paths = [];
  const data = [{ label: "BOKO 1000", value: "/product" }];
  const search = { data, loading: false, search() {} };
  const { MainSearch } = createLoader({
    react: { ...runner.react, lazy: () => "LazyCard" },
    "react/jsx-runtime": { jsx: element, jsxs: element, Fragment: "Fragment" },
    "next-intl": { useTranslations: () => (key) => key },
    "@/componets/atoms": { Icon: "Icon", Button: "Button" },
    "@/componets/molecules": { Autocomplete: "Autocomplete" },
    "@/lib/mobileUi": {},
    "@/lib/storefrontAnalytics": { trackSearch() {} },
    "@/utils/navigation": {
      useRouter: () => ({ push: (path) => paths.push(path) })
    },
    "./useProductSearch": { useProductSearch: () => search }
  })(`${src}componets/molecules/MainSearch/index.tsx`);
  const render = () => {
    const nodes = {};
    walk(runner.render(MainSearch), ({ type, props }) => {
      nodes[type] = props;
    });
    return nodes;
  };
  for (const value of ["0", "00", "0000", "1000", "000 W", ""]) {
    render().Autocomplete.setCurrentValue(value);
    assert.deepEqual(render().Autocomplete.options, data);
  }
  render().Autocomplete.setCurrentValue(" 000 ");
  search.loading = true;
  assert.deepEqual(
    render().Autocomplete.options.map((o) => o.value),
    ["/game/assembly"]
  );
  search.loading = false;
  const { Autocomplete: field } = render();
  assert.deepEqual(
    field.options.map((o) => o.value),
    ["/game/assembly", "/product"]
  );
  assert.equal(field.options[1], data[0]);
  assert.deepEqual(paths, []);
  field.handleOptionClick(field.options[0]);
  assert.deepEqual(paths, ["/game/assembly"]);
  assert.equal(render().Autocomplete.currentValue, "");
  render().Autocomplete.setCurrentValue(" 000 ");
  render().form.onSubmit({ preventDefault() {} });
  assert.deepEqual(paths, ["/game/assembly", "/search?search=000"]);
});

test("the results page keeps its product section below the secret link", async () => {
  const runner = createHookRunner();
  const products = [{ id: 1 }, { id: 2 }];
  const { SearchPage } = createLoader({
    react: { ...runner.react, lazy: () => "LazyCard" },
    "react/jsx-runtime": { jsx: element, jsxs: element, Fragment: "Fragment" },
    "next-intl": { useTranslations: () => (key) => key, useLocale: () => "uk" },
    "@apollo/client": {
      useLazyQuery: () => [
        async () => ({
          data: {
            products: {
              data: products,
              meta: { pagination: { page: 1, pageCount: 1 } }
            }
          }
        }),
        { loading: false }
      ]
    },
    "@/componets/atoms": { Typography: "Typography" },
    "@/componets/organisms": { ProductSection: "ProductSection" },
    "@/query/schema": {},
    "@/hooks/useCheckoutReadMessages": { useCheckoutReadMessages: () => ({}) },
    "@/utils/helpers": { getLocale: () => "uk" },
    "@/utils/navigation": { Link: "Link" }
  })(`${src}componets/pages/SearchPage.tsx`);
  const render = (value) => {
    const nodes = [];
    walk(
      runner.render(() => SearchPage({ value })),
      (node) => nodes.push(node)
    );
    return nodes;
  };
  render("000");
  await new Promise((resolve) => setImmediate(resolve));
  const nodes = render("000");
  const index = nodes.findIndex((n) => n.type.name === "SecretArticleLink");
  assert.ok(index >= 0);
  const section = nodes.findIndex((n) => n.type === "ProductSection");
  assert.ok(section > index);
  assert.deepEqual(nodes[section].props.data, products);
  assert.ok(!render("1000").some((n) => n.type.name === "SecretArticleLink"));
});

test("repeated search parameters use the first term in both URL formats", async () => {
  const { default: Search } = createLoader({
    "react/jsx-runtime": { jsx: element, jsxs: element, Fragment: "Fragment" },
    "next-intl/server": { getTranslations: async () => (key) => key },
    "@/componets/molecules/Breadcrumb": { Breadcrumb: "Breadcrumb" },
    "@/componets/pages/SearchPage": { SearchPage: "SearchPage" },
    "@/utils/seo/breadcrumbs": { getBreadcrumbProps: async () => ({}) }
  })(`${src}app/[locale]/search/page.tsx`);
  for (const key of ["search", "seach"]) {
    const tree = await Search({
      params: { locale: "uk" },
      searchParams: { [key]: ["1000", "000"] }
    });
    const page = tree.props.children.find((node) => node.type === "SearchPage");
    assert.equal(page.props.value, "1000");
  }
});
