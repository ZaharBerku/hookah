import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const { brandImages } = createLoader({})(
  resolve(src, "utils/seo/brandImages.ts")
);
const product = (url) => ({
  attributes: { previewImage: { data: { attributes: { url } } } }
});
const list = {
  products: [
    { attributes: { previewImage: { data: null } } },
    product(
      "https://strapi-hookah-images.s3.us-east-1.amazonaws.com/card.webp"
    ),
    product("https://cdn.test/later.webp")
  ]
};

test("the first usable product preview becomes a single CDN image", () => {
  assert.deepEqual(brandImages(null, list), [
    { url: "https://d2l5za98n7intq.cloudfront.net/card.webp" }
  ]);
});

test("a product photo wins over raster and SVG logos", () => {
  for (const logo of [
    "https://cdn.test/logo.png",
    "https://cdn.test/logo.svg"
  ]) {
    assert.deepEqual(brandImages(logo, list), [
      { url: "https://d2l5za98n7intq.cloudfront.net/card.webp" }
    ]);
  }
});

test("only a raster logo can stand in for missing photos", () => {
  for (const slice of [{ products: [] }, null]) {
    assert.deepEqual(brandImages("https://cdn.test/logo.SvG?v=1", slice), []);
    assert.deepEqual(brandImages("  https://cdn.test/logo.png  ", slice), [
      { url: "https://cdn.test/logo.png" }
    ]);
  }
});

test("invalid logos and previews are skipped, including placeholders and missing paths", () => {
  const invalid = [
    123,
    {},
    "",
    "   ",
    "not a URL",
    "/relative.webp",
    "https://",
    "https:foo",
    "https://cdn.test/%20",
    "https://cdn.test/",
    "https://cdn.test/%75ndefined",
    "http://cdn.test/image.jpg",
    "https://user:pass@cdn.test/image.jpg",
    "https://hookahstore.com.ua/og-image.png?x=1",
    "https://cdn.test/images/product-placeholder.svg",
    "https://cdn.test/photo.SVG?format=png",
    "https://cdn.test/undefined",
    "https://cdn.test/uploads/null?x=1"
  ];
  for (const logo of invalid) {
    assert.deepEqual(brandImages(logo, null), []);
    assert.deepEqual(brandImages(logo, list), [
      { url: "https://d2l5za98n7intq.cloudfront.net/card.webp" }
    ]);
  }
  const products = [null, {}, { attributes: {} }, ...invalid.map(product)];
  assert.deepEqual(brandImages(null, { products }), []);
  assert.deepEqual(brandImages(null, null), []);
});
