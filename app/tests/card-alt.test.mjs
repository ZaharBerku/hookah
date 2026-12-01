import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");

const { CardHeader } = createLoader({
  "@/componets/atoms/Icon": { Icon: () => null },
  "@/componets/atoms/Image": {
    Image: ({ alt, fallbackSrc }) =>
      React.createElement("img", { src: fallbackSrc, alt })
  }
})(resolve(src, "componets/organisms/Card/CardHeader.tsx"));

test("the no-JavaScript card image carries the product name", () => {
  const html = renderToStaticMarkup(
    React.createElement(CardHeader, {
      image: { src: "/image.webp", alt: "Тютюн Molfar 100 г" },
      formats: {},
      showImage: false
    })
  );
  assert.match(html, /<noscript>/);
  assert.match(html, /<img src="\/image\.webp" alt="Тютюн Molfar 100 г"/);
});

test("the placeholder label gives way to the image when scripts are off", () => {
  const html = renderToStaticMarkup(
    React.createElement(CardHeader, {
      image: { src: "/image.webp", alt: "Тютюн Molfar 100 г" },
      formats: {},
      showImage: false
    })
  );
  assert.match(
    html,
    /<span class="sr-only \[&amp;:has\(\+noscript_img\)\]:hidden" role="img" aria-label="Тютюн Molfar 100 г"><\/span><noscript>/
  );
});
