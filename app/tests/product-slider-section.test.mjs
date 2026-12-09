import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");

const { ProductSliderSection } = createLoader({
  "next-intl": { useTranslations: () => (key) => key },
  "@/componets/atoms": {
    Button: ({ children, href }) => React.createElement("a", { href }, children)
  },
  "@/componets/molecules": {
    SectionName: ({ name }) => React.createElement("h2", null, name),
    PaginationButton: () => React.createElement("button")
  },
  "@/hoc": { WrapperActionsProduct: ({ children }) => children },
  "../ProductRow": {
    ProductRow: ({ data }) =>
      React.createElement("ul", { "data-count": data.length })
  }
})(resolve(src, "componets/organisms/ProductSliderSection/index.tsx"));

const render = (data) =>
  renderToStaticMarkup(
    React.createElement(ProductSliderSection, {
      data,
      name: "Акції",
      content: "Акційні пропозиції",
      href: "/discount-products"
    })
  );

test("a home row without products renders nothing", () => {
  for (const data of [[], undefined, null]) {
    assert.equal(render(data), "");
  }
});

test("a home row with products shows its heading, products and link", () => {
  const html = render([{ id: 1 }, { id: 2 }]);
  assert.match(html, /<h2>Акції<\/h2>/);
  assert.match(html, /data-count="2"/);
  assert.match(html, /href="\/discount-products"/);
});
