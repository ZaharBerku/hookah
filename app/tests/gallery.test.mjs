import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");

const carousels = [];
const measured = [];
const { Gallery } = createLoader({
  "embla-carousel-react": {
    __esModule: true,
    default: (options) => {
      carousels.push(options);
      return [() => {}, undefined];
    }
  },
  "@/componets/atoms": { Icon: () => null },
  "next-intl": {
    useTranslations: () => (key, values) =>
      values ? `${key}(${Object.values(values).join("|")})` : key
  },
  "@/componets/molecules": {
    PaginationButton: ({ type }) =>
      React.createElement("button", { "data-arrow": type })
  },
  "@/hooks": {
    useImageDimensions: ({ url }) => {
      measured.push(url);
      return { width: 0, height: 0 };
    }
  }
})(resolve(src, "componets/organisms/Gallery/index.tsx"));

const { IMAGE_SIZES } = createLoader({})(resolve(src, "utils/imageSizes.ts"));

const S3 = "https://strapi-hookah-images.s3.us-east-1.amazonaws.com";
const CDN = "https://d2l5za98n7intq.cloudfront.net";

const images = (count) =>
  Array.from({ length: count }, (_, index) => ({
    attributes: { url: `/image-${index}.webp`, alternativeText: `alt ${index}` }
  }));
const render = (count, list = images(count)) =>
  renderToStaticMarkup(React.createElement(Gallery, { images: list }));
const imgTags = (html) =>
  [...html.matchAll(/<img [^>]*>/g)].map(([tag]) => tag);
const attr = (tag, name) => tag.match(new RegExp(`${name}="([^"]*)"`))?.[1];
const imagesOf = (html) =>
  imgTags(html).map(
    (tag) =>
      `${attr(tag, "src")}:${attr(tag, "loading") === "lazy" ? "lazy" : "eager"}`
  );

test("several images render thumbnails, slides and arrows without Swiper markup", () => {
  carousels.length = 0;
  const html = render(3);
  assert.deepEqual(imagesOf(html), [
    "/image-0.webp:lazy",
    "/image-1.webp:lazy",
    "/image-2.webp:lazy",
    "/image-0.webp:eager",
    "/image-1.webp:lazy",
    "/image-2.webp:lazy"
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
  assert.deepEqual(imagesOf(html), ["/image-0.webp:eager"]);
  assert.doesNotMatch(html, /data-arrow="/);
});

const product = (url, extra = {}) => ({
  attributes: {
    url: `${S3}/${url}`,
    width: 1600,
    height: 1200,
    alternativeText: "Kaloud",
    ...extra
  }
});
const flatFormats = (hash, ext) =>
  Object.fromEntries(
    Object.entries({
      thumbnail: 156,
      small: 500,
      medium: 750,
      large: 1000
    }).map(([key, width]) => [
      key,
      { url: `${S3}/${key}_${hash}${ext}`, width }
    ])
  );

test("a JPEG or WebP product image offers Strapi's sizes and the original from the CDN", () => {
  for (const ext of [".jpg", ".webp"]) {
    const html = render(1, [
      product(`kaloud_abc${ext}`, { formats: flatFormats("kaloud_abc", ext) })
    ]);
    const [main] = imgTags(html);
    assert.equal(
      attr(main, "srcSet"),
      [
        `${CDN}/thumbnail_kaloud_abc${ext} 156w`,
        `${CDN}/small_kaloud_abc${ext} 500w`,
        `${CDN}/medium_kaloud_abc${ext} 750w`,
        `${CDN}/large_kaloud_abc${ext} 1000w`,
        `${CDN}/kaloud_abc${ext} 1600w`
      ].join(", ")
    );
    assert.equal(attr(main, "sizes"), IMAGE_SIZES.gallerySingle);
    assert.equal(attr(main, "src"), `${CDN}/kaloud_abc${ext}`);
    assert.notEqual(attr(main, "loading"), "lazy");
  }
});

test("a PNG product image uses Strapi's lighter resized files, not the optimizer", () => {
  const formats = flatFormats("kaloud_abc", ".png");
  formats.small.size = 400;
  formats.medium.size = 90;
  formats.large.size = 150;
  const html = render(1, [product("kaloud_abc.png", { formats, size: 900 })]);
  const [main] = imgTags(html);
  assert.equal(
    attr(main, "srcSet"),
    [
      `${CDN}/thumbnail_kaloud_abc.png 156w`,
      `${CDN}/medium_kaloud_abc.png 750w`,
      `${CDN}/large_kaloud_abc.png 1000w`,
      `${CDN}/kaloud_abc.png 1600w`
    ].join(", ")
  );
  assert.doesNotMatch(html, /_next\/image|amazonaws/);
});

test("gallery images keep the fill layout so the slides do not shift", () => {
  const html = render(2, [
    product("a.jpg", { formats: flatFormats("a", ".jpg") }),
    product("b.jpg")
  ]);
  for (const tag of imgTags(html)) {
    assert.match(
      attr(tag, "style"),
      /position:absolute;height:100%;width:100%;inset:0;color:transparent/
    );
    assert.equal(attr(tag, "decoding"), "async");
  }
  const thumbs = imgTags(html).slice(0, 2);
  for (const tag of thumbs) {
    assert.equal(attr(tag, "sizes"), IMAGE_SIZES.galleryThumb);
  }
});

test("the gallery lists AVIF before WebP and never uses the image optimizer", () => {
  const formats = {
    ...flatFormats("kaloud_abc", ".webp"),
    medium_avif: {
      url: `${S3}/avif_medium_kaloud_abc.avif`,
      width: 750,
      mime: "image/avif"
    }
  };
  const html = render(1, [product("kaloud_abc.webp", { formats })]);
  const avifAt = html.indexOf('type="image/avif"');
  assert.ok(avifAt > 0);
  assert.ok(avifAt < html.indexOf("<img "));
  assert.match(html, new RegExp(`${CDN}/avif_medium_kaloud_abc.avif\\ 750w`));
  assert.doesNotMatch(html, /_next\/image/);
});

test("the gallery takes image dimensions from Strapi and measures only images without them", () => {
  measured.length = 0;
  render(1, [product("kaloud_abc.jpg")]);
  assert.deepEqual(measured, [""]);
  measured.length = 0;
  render(1, [product("kaloud_abc.jpg", { width: null, height: null })]);
  assert.deepEqual(measured, [`${CDN}/kaloud_abc.jpg`]);
});

const withAlt = (alternativeText, name = "kaloud.jpg") => ({
  attributes: {
    url: `${S3}/kaloud_abc.jpg`,
    width: 1600,
    height: 1600,
    alternativeText,
    name
  }
});
const altsOf = (html) => imgTags(html).map((tag) => attr(tag, "alt"));
const renderNamed = (list) =>
  renderToStaticMarkup(
    React.createElement(Gallery, { images: list, name: "Kaloud Lotus I+" })
  );

test("a file-name or slug alt falls back to the product name with the photo number", () => {
  const html = renderNamed([
    withAlt("shlang-dlya-kalyanu-yahya-set-02"),
    withAlt("IMG_2041.JPG"),
    withAlt("lotus-front", "lotus-front.png"),
    withAlt("Kaloud Lotus I+ on a black bowl")
  ]);
  const main = altsOf(html).slice(4);
  assert.deepEqual(main, [
    "productImage(Kaloud Lotus I+|1)",
    "productImage(Kaloud Lotus I+|2)",
    "productImage(Kaloud Lotus I+|3)",
    "Kaloud Lotus I+ on a black bowl"
  ]);
});

test("the gallery's product-name alt numbers the photos in both locales", () => {
  const messages = (locale) =>
    JSON.parse(readFileSync(resolve(src, `../messages/${locale}.json`), "utf8"))
      .A11y.productImage;
  for (const locale of ["uk", "ru"]) {
    assert.match(messages(locale), /\{name\}/);
    assert.match(messages(locale), /\{index\}/);
  }
  assert.deepEqual(altsOf(renderNamed([withAlt("kaloud-lotus")])), [
    "Kaloud Lotus I+"
  ]);
});
