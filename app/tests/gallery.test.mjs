import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");

const carousels = [];
const { Gallery } = createLoader({
  "embla-carousel-react": {
    __esModule: true,
    default: (options) => {
      carousels.push(options);
      return [() => {}, undefined];
    }
  },
  "next/image": {
    __esModule: true,
    default: ({ src: source, alt, priority, loading }) =>
      React.createElement("img", {
        src: source,
        alt,
        "data-priority": String(Boolean(priority)),
        "data-loading": loading ?? "default"
      })
  },
  "@/componets/atoms": { Icon: () => null },
  "next-intl": { useTranslations: () => (key) => key },
  "@/componets/molecules": {
    PaginationButton: ({ type }) =>
      React.createElement("button", { "data-arrow": type })
  },
  "@/hooks": { useImageDimensions: () => ({ width: 0, height: 0 }) },
  "@/utils/helpers/replaceS3WithCDN": { replaceS3WithCDN: (url) => url }
})(resolve(src, "componets/organisms/Gallery/index.tsx"));

const images = (count) =>
  Array.from({ length: count }, (_, index) => ({
    attributes: { url: `/image-${index}.webp`, alternativeText: `alt ${index}` }
  }));
const render = (count) =>
  renderToStaticMarkup(React.createElement(Gallery, { images: images(count) }));
const imagesOf = (html) =>
  [...html.matchAll(/<img src="([^"]+)"[^>]*data-priority="(\w+)"/g)].map(
    ([, source, priority]) => `${source}:${priority}`
  );

test("several images render thumbnails, slides and arrows without Swiper markup", () => {
  carousels.length = 0;
  const html = render(3);
  assert.deepEqual(imagesOf(html), [
    "/image-0.webp:false",
    "/image-1.webp:false",
    "/image-2.webp:false",
    "/image-0.webp:true",
    "/image-1.webp:false",
    "/image-2.webp:false"
  ]);
  assert.equal(html.match(/data-arrow="/g).length, 2);
  assert.equal(carousels.length, 2);
  assert.doesNotMatch(html, /class="[^"]*\bswiper/);
  assert.doesNotMatch(html, /pswp/);
});

test("the thumbnail carousel is set to a vertical axis from 780 px", () => {
  carousels.length = 0;
  render(3);
  const thumbs = carousels.find((options) => options?.breakpoints);
  assert.deepEqual(thumbs.breakpoints, { "(min-width: 780px)": { axis: "y" } });
  assert.equal(thumbs.dragFree, true);
});

test("a single image renders alone, prioritised, without thumbnails or arrows", () => {
  const html = render(1);
  assert.deepEqual(imagesOf(html), ["/image-0.webp:true"]);
  assert.doesNotMatch(html, /data-arrow="/);
});
