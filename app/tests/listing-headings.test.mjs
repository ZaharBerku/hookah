import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");

const headingsOf = (html) =>
  Array.from(html.matchAll(/<(h[1-6])[\s>]/g), ([, tag]) => tag);

const product = (id) => ({
  id,
  attributes: { name: `Product ${id}`, price: 100, compositeId: id }
});

const loadSection = () =>
  createLoader({
    "next-intl": { useTranslations: () => (key) => key },
    "@/componets/atoms": { Button: () => null, Icon: () => null },
    "@/componets/atoms/Stars": { Stars: () => null, formatRating: String },
    "@/componets/atoms/Typography": createLoader({})(
      resolve(src, "componets/atoms/Typography/index.tsx")
    ),
    "@/componets/molecules/Price": { Price: () => null },
    "@/hoc": { WrapperActionsProduct: ({ children }) => children },
    "@/utils/navigation": {
      Link: ({ children, href }) => React.createElement("a", { href }, children)
    },
    "./CardFooter": { CardFooter: () => null },
    "./CardHeader": { CardHeader: () => null },
    "./DisabledCape": { DisabledCape: () => null }
  })(resolve(src, "componets/organisms/ProductSection/index.tsx"));

test("a product card names its product with the heading level it is given", () => {
  const { CardBody } = createLoader({
    "next-intl": { useTranslations: () => (key) => key },
    "@/componets/atoms/Stars": { Stars: () => null, formatRating: String },
    "@/componets/molecules/Price": { Price: () => null }
  })(resolve(src, "componets/organisms/Card/CardBody.tsx"));
  const render = (props) =>
    headingsOf(
      renderToStaticMarkup(
        React.createElement(CardBody, { name: "Swipe", price: 1, ...props })
      )
    );

  assert.deepEqual(render({}), ["h3"]);
  assert.deepEqual(render({ heading: "h2" }), ["h2"]);
});

test("product cards follow the page title without skipping a heading level", () => {
  const { ProductSection } = loadSection();
  const listing = renderToStaticMarkup(
    React.createElement(
      "main",
      null,
      React.createElement("h1", null, "Swipe"),
      React.createElement(ProductSection, {
        data: [product("1"), product("2")]
      })
    )
  );
  assert.deepEqual(headingsOf(listing), ["h1", "h2", "h2"]);

  const underSection = renderToStaticMarkup(
    React.createElement(ProductSection, {
      data: [product("1")],
      cardHeading: "h3"
    })
  );
  assert.deepEqual(headingsOf(underSection), ["h3"]);
});

const renderSelection = (sections, props) => {
  const { LandingSelection } = createLoader({
    "@/componets/atoms/Button/index.constants": { colorClasses: {} },
    "@/componets/atoms/TextLinks": { TextLinks: ({ text }) => text },
    "@/componets/organisms/ProductSection": {
      ProductSection: (props) => {
        sections.push(props.cardHeading);
        return null;
      }
    },
    "@/utils/navigation/link": { __esModule: true, default: () => null }
  })(resolve(src, "componets/organisms/LandingSelection/index.tsx"));
  const selection = React.createElement(LandingSelection, {
    label: "Hookahs in Kyiv",
    locale: "uk",
    products: [product("1")],
    all: { href: "/hookah", label: "All" },
    ...props
  });
  return renderToStaticMarkup(
    React.createElement(
      "html",
      null,
      React.createElement("body", null, selection)
    )
  );
};

test("a landing selection nests its cards under its own heading when it has one", () => {
  const sections = [];
  renderSelection(sections, { heading: "Picks" });
  renderSelection(sections);
  assert.deepEqual(sections, ["h3", "h2"]);
});

test("a city selection waits only for its first intro paragraph", () => {
  const html = renderSelection([], { intro: ["First", "Second"] });
  const head = html.match(/<head>(.*?)<\/head>/s)[1];
  assert.match(
    head,
    /<link rel="expect" href="#listing-intro" blocking="render"/
  );
  assert.equal(html.match(/rel="expect"/g).length, 1);
  assert.equal(html.match(/id="listing-intro"/g).length, 1);
  const classes =
    "max-w-4xl text-black text-opacity-70 text-sm leading-relaxed";
  assert.ok(
    html.includes(
      `</h1><p id="listing-intro" class="${classes}">First</p><p class="${classes}">Second</p>`
    )
  );
  for (const intro of [undefined, []]) {
    assert.doesNotMatch(
      renderSelection([], { intro, text: "Selection" }),
      /rel="expect"|id="listing-intro"/
    );
  }
});
