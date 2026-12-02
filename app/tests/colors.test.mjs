import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");

const loadColors = (result) => {
  const queries = [];
  const { Colors } = createLoader({
    "@apollo/client": {
      useQuery: (query, options) => {
        queries.push(options.variables);
        return result;
      }
    },
    "next-intl": {
      useLocale: () => "ru",
      useTranslations: () => (key) => key
    },
    "@/componets/molecules": {
      Color: ({ name, href }) => React.createElement("a", { href }, name),
      ColorsSkeleton: () => React.createElement("i", null, "skeleton")
    }
  })(join(src, "componets/molecules/Colors/index.tsx"));
  const render = () =>
    renderToStaticMarkup(
      React.createElement(Colors, {
        productOdId: 7,
        compositeId: "7-red",
        query: {}
      })
    );
  return { queries, render };
};

const variant = (compositeId, name) => ({
  attributes: {
    compositeId,
    category: { data: { attributes: { name: "hookah" } } },
    brand: { data: { attributes: { slug: "alpha" } } },
    type: { data: null },
    additionalInfo: [{ colors: { data: [{ attributes: { name } }] } }]
  }
});

test("colours are asked for in the page locale", () => {
  const { queries, render } = loadColors({ loading: true });
  assert.equal(render(), "<i>skeleton</i>");
  assert.deepEqual(queries, [{ productOdId: 7, locale: "ru" }]);
});

test("colours render nothing when the query returned no data or one variant", () => {
  for (const data of [undefined, null, {}, { products: null }]) {
    assert.equal(loadColors({ loading: false, data }).render(), "");
  }
  const single = { products: { data: [variant("7-red", "Красный")] } };
  assert.equal(loadColors({ loading: false, data: single }).render(), "");
});

test("colours link every variant of the product", () => {
  const data = {
    products: {
      data: [variant("7-red", "Красный"), variant("8-blue", "Синий")]
    }
  };
  const html = loadColors({ loading: false, data }).render();
  assert.match(html, /href="\/hookah\/alpha\/7-red">Красный/);
  assert.match(html, /href="\/hookah\/alpha\/8-blue">Синий/);
});
