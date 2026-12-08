import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const { visit } = appRequire("graphql");

const load = createLoader({
  "@/componets/atoms/Icon": { Icon: () => null },
  "@/utils/navigation": {
    Link: ({ children, ...props }) => React.createElement("a", props, children)
  }
});
const { Color } = load(resolve(src, "componets/molecules/Color/index.tsx"));
const SWATCH_QUERIES = [
  load(resolve(src, "query/hookah.ts")).GET_HOOKAHS_BY_PRODUCT_OD_ID_QUERY,
  load(resolve(src, "query/accessory.ts")).GET_ACCESSORY_BY_PRODUCT_OD_ID_QUERY,
  load(resolve(src, "query/bongProduct.ts")).GET_BONG_BY_PRODUCT_OD_ID_QUERY
];

const swatchFields = (document) => {
  let fields;
  visit(document, {
    Field(node) {
      if (node.name.value !== "imageColor") return;
      const data = node.selectionSet.selections.find(
        (field) => field.name.value === "data"
      );
      const attributes = data.selectionSet.selections.find(
        (field) => field.name.value === "attributes"
      );
      fields = attributes.selectionSet.selections.map(
        (field) => field.name.value
      );
    }
  });
  return fields;
};

const S3 = "https://strapi-hookah-images.s3.us-east-1.amazonaws.com";
const CDN = "https://d2l5za98n7intq.cloudfront.net";
const stored = (key, width, mime) => ({
  url: `${S3}/${key}_red_abc.${mime.split("/")[1]}`,
  width,
  height: width,
  size: width / 10,
  mime,
  ext: `.${mime.split("/")[1]}`,
  hash: `${key}_red_abc`
});
const strapiFile = {
  ...stored("original", 1200, "image/png"),
  url: `${S3}/red_abc.png`,
  previewUrl: null,
  alternativeText: null,
  formats: {
    thumbnail: stored("thumbnail", 156, "image/png"),
    w200: stored("w200", 200, "image/webp"),
    w200_avif: stored("w200_avif", 200, "image/avif"),
    w600: stored("w600", 600, "image/webp")
  }
};
const asQueried = (fields) =>
  Object.fromEntries(fields.map((field) => [field, strapiFile[field]]));

const swatchSrc = (imageData) =>
  renderToStaticMarkup(
    React.createElement(Color, {
      href: "/hookah/a/1",
      color: "#ff0000",
      name: "Red",
      isSelected: false,
      imageData
    })
  ).match(/<img [^>]*src="([^"]+)"/)?.[1];

test("each swatch query asks for what picking a small file needs", () => {
  for (const document of SWATCH_QUERIES) {
    const fields = swatchFields(document);
    for (const field of ["url", "width", "size", "mime", "formats"]) {
      assert.ok(fields.includes(field), field);
    }
  }
});

test("a swatch built from the queried fields shows a small file from the CDN", () => {
  for (const document of SWATCH_QUERIES) {
    const src = swatchSrc(asQueried(swatchFields(document)));
    assert.equal(src, `${CDN}/thumbnail_red_abc.png`);
  }
});

test("a swatch never shows an AVIF file or the S3 host", () => {
  const src = swatchSrc({
    ...asQueried(["url", "width", "size", "mime"]),
    formats: { w200_avif: strapiFile.formats.w200_avif }
  });
  assert.equal(src, `${CDN}/red_abc.png`);
});
