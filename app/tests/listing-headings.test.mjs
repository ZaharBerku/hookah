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

test("a landing selection nests its cards under its own heading when it has one", () => {
  const sections = [];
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
  const props = {
    label: "Hookahs in Kyiv",
    locale: "uk",
    products: [product("1")],
    all: { href: "/hookah", label: "All" }
  };
  renderToStaticMarkup(
    React.createElement(LandingSelection, { ...props, heading: "Picks" })
  );
  renderToStaticMarkup(React.createElement(LandingSelection, props));
  assert.deepEqual(sections, ["h3", "h2"]);
});
