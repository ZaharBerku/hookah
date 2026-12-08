import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");

const { CardHeader } = createLoader({
  "@/componets/atoms/Icon": { Icon: () => null },
  "@/componets/atoms/Image": {
    Image: ({ alt, image }) =>
      React.createElement("img", { src: image.url, alt })
  }
})(resolve(src, "componets/organisms/Card/CardHeader.tsx"));

test("the no-JavaScript card image carries the product name", () => {
  const html = renderToStaticMarkup(
    React.createElement(CardHeader, {
      image: { src: "/image.webp", alt: "Тютюн Molfar 100 г" },
      cmsImage: { url: "/image.webp" },
      showImage: false
    })
  );
  assert.match(html, /<noscript /);
  assert.match(html, /<img src="\/image\.webp" alt="Тютюн Molfar 100 г"/);
});

test("assistive technology gets the label and not the no-JavaScript image", () => {
  const html = renderToStaticMarkup(
    React.createElement(CardHeader, {
      image: { src: "/image.webp", alt: "Тютюн Molfar 100 г" },
      cmsImage: { url: "/image.webp" },
      showImage: false
    })
  );
  assert.match(
    html,
    /<span class="sr-only" role="img" aria-label="Тютюн Molfar 100 г"><\/span><noscript aria-hidden="true"><img /
  );
});
