import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");

const relation = (attributes) => ({ data: { attributes } });

const linkRecorder = () => {
  const links = [];
  const Link = ({ href, prefetch, children }) => {
    links.push({ href, prefetch });
    return React.createElement("a", { href }, children);
  };
  return { links, navigation: { Link } };
};

test("product cards do not prefetch the product page", () => {
  const { links, navigation } = linkRecorder();
  const Card = createLoader({
    "@/utils/helpers": { isInStock: () => true, saveScrollTarget: () => {} },
    "@/utils/navigation": navigation,
    "./CardBody": { CardBody: () => null },
    "./CardFooter": { CardFooter: () => null },
    "./CardHeader": { CardHeader: () => null },
    "./DisabledCape": { DisabledCape: () => null }
  })(resolve(src, "componets/organisms/Card/index.tsx")).default;
  renderToStaticMarkup(
    React.createElement(Card, {
      card: {
        id: "1",
        attributes: {
          name: "Molfar Pear",
          compositeId: "7-molfar-pear",
          numberOf: 3,
          category: relation({ name: "tobacco" }),
          brand: relation({ slug: "molfar" }),
          type: null
        }
      }
    })
  );
  assert.deepEqual(links, [
    { href: "/tobacco/molfar/7-molfar-pear", prefetch: false }
  ]);
});

test("colour switches do not prefetch the other variants", () => {
  const { links, navigation } = linkRecorder();
  const { Color } = createLoader({
    "@/componets/atoms/Icon": { Icon: () => null },
    "next/image": { __esModule: true, default: () => null },
    "@/utils/navigation": navigation
  })(resolve(src, "componets/molecules/Color/index.tsx"));
  renderToStaticMarkup(
    React.createElement(Color, {
      href: "/hookah/alpha/8-blue",
      name: "Blue",
      color: "#00f",
      isSelected: false
    })
  );
  assert.deepEqual(links, [{ href: "/hookah/alpha/8-blue", prefetch: false }]);
});

test("cart items do not prefetch the product page", () => {
  const { links, navigation } = linkRecorder();
  const { CartCard } = createLoader({
    "@/componets/atoms": {
      Typography: ({ text }) => React.createElement("span", null, text),
      Button: ({ children }) => React.createElement("button", null, children),
      Icon: () => null
    },
    "@/componets/molecules": { Counter: () => null },
    "@/hooks": { useStores: () => ({ modal: {} }) },
    "next-intl": { useTranslations: () => (key) => key },
    "@/utils/navigation": navigation
  })(resolve(src, "componets/organisms/CartCard/index.tsx"));
  renderToStaticMarkup(
    React.createElement(CartCard, {
      compositeId: "7-molfar-pear",
      image: { src: "/pear.webp" },
      name: "Molfar Pear",
      price: 100,
      discount: 0,
      quantity: 1,
      availabilityQuantity: 3,
      href: "/tobacco/molfar/7-molfar-pear"
    })
  );
  assert.ok(links.length > 0);
  for (const link of links) {
    assert.deepEqual(link, {
      href: "/tobacco/molfar/7-molfar-pear",
      prefetch: false
    });
  }
});
