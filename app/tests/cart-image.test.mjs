import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");

const load = createLoader({
  "@/componets/atoms": {
    Typography: ({ text }) => React.createElement("span", null, text),
    Button: ({ children }) => React.createElement("button", null, children),
    Icon: () => null
  },
  "@/componets/molecules": { Counter: () => null },
  "@/hooks": { useStores: () => ({ modal: {} }) },
  "next-intl": { useTranslations: () => (key) => key },
  "@/utils/navigation": {
    Link: ({ children, ...props }) => React.createElement("a", props, children)
  }
});
const { CartCard } = load(
  resolve(src, "componets/organisms/CartCard/index.tsx")
);
const { IMAGE_SIZES } = load(resolve(src, "utils/imageSizes.ts"));

const S3 = "https://strapi-hookah-images.s3.us-east-1.amazonaws.com";
const CDN = "https://d2l5za98n7intq.cloudfront.net";

const render = (cmsImage) =>
  renderToStaticMarkup(
    React.createElement(CartCard, {
      compositeId: "126-apple-tart",
      image: { cmsImage, alt: "Swipe Apple Tart" },
      name: "Swipe Apple Tart",
      price: 100,
      discount: 0,
      quantity: 1,
      availabilityQuantity: 3
    })
  );

test("a cart line lets the browser pick a small stored file for its 64-128 px slot", () => {
  const html = render({
    url: `${S3}/apple_tart.png`,
    width: 1080,
    mime: "image/png",
    formats: {
      thumbnail: {
        url: `${S3}/thumbnail_apple_tart.png`,
        width: 156,
        mime: "image/png"
      }
    }
  });
  const img = html.match(/<img [^>]*>/)[0];
  assert.match(
    img,
    new RegExp(
      `srcSet="${CDN}/thumbnail_apple_tart.png 156w, ${CDN}/apple_tart.png 1080w"`
    )
  );
  assert.match(img, new RegExp(`sizes="\\(min-width: 768px\\) 128px, 64px"`));
  assert.equal(IMAGE_SIZES.cartItem, "(min-width: 768px) 128px, 64px");
  assert.match(img, /alt="Swipe Apple Tart"/);
  assert.doesNotMatch(html, /amazonaws|_next\/image/);
});

test("a cart line without an image shows the placeholder", () => {
  assert.match(
    render(undefined),
    /<img [^>]*src="[^"]*product-placeholder\.svg"/
  );
});

test("quoted cards show the agreed unit and line amounts and identify a fallback at the product", () => {
  const quoted = (status) =>
    renderToStaticMarkup(
      React.createElement(CartCard, {
        compositeId: "101-x",
        image: {},
        name: "Bamboo",
        price: 399,
        discount: 10,
        quantity: 2,
        availabilityQuantity: 3,
        line: {
          status,
          unitKop: 12345,
          totalKop: status === "cost" ? 24690 : 24600
        }
      })
    );
  assert.match(quoted("cost"), /₴123,45.*₴246,90/);
  assert.doesNotMatch(quoted("cost"), /399|359|fallback/);
  assert.match(quoted("fallback"), /Bamboo.*fallback/);
  assert.match(quoted("fallback"), /₴246</);
  assert.doesNotMatch(quoted("regular"), /fallback/);
});
