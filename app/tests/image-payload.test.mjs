import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const load = createLoader({});
const { cmsImageSources, cmsImageUrl, compactImages } = load(
  resolve(src, "utils/helpers/cmsImage.ts")
);
const { MAX_PARTS, splitStored } = load(resolve(src, "lib/catalogRead.ts"));

const S3 = "https://strapi-hookah-images.s3.us-east-1.amazonaws.com";
const HASH = "kalyan_hornet_wing_9ab740201f";

// The shape Strapi returns for each stored file.
const stored = (key, width, mime) => {
  const ext = { "image/avif": ".avif", "image/webp": ".webp" }[mime] ?? ".jpg";
  return {
    ext,
    url: `${S3}/${key}_${HASH}${ext}`,
    etag: "a2073c71cd9a153204045ec7d0898a19",
    hash: `${key}_${HASH}`,
    mime,
    name: `${key}_kalyan-hornet-wing${ext}`,
    path: null,
    size: Math.round(width * 0.06 * 100) / 100,
    width,
    height: width,
    sizeInBytes: Math.round(width * 60)
  };
};

// About 17 files per image once every upload is converted.
const backfilled = () => {
  const formats = {
    thumbnail: stored("thumbnail", 156, "image/jpeg"),
    small: stored("small", 500, "image/jpeg"),
    medium: stored("medium", 750, "image/jpeg"),
    large: stored("large", 1000, "image/jpeg")
  };
  for (const width of [200, 400, 600, 800, 1200, 1600]) {
    formats[`w${width}`] = stored(`w${width}`, width, "image/webp");
  }
  for (const key of [
    "thumbnail",
    "w200",
    "w400",
    "w600",
    "w800",
    "w1200",
    "w1600"
  ]) {
    formats[`${key}_avif`] = stored(
      `${key}_avif`,
      formats[key].width,
      "image/avif"
    );
  }
  return formats;
};

const image = (formats) => ({
  url: `${S3}/${HASH}.jpg`,
  alternativeText: null,
  width: 2000,
  height: 2000,
  size: 140,
  mime: "image/jpeg",
  formats
});

const legacy = () => {
  const nested = (key, width) => ({
    origin: stored(key, width, "image/jpeg"),
    webp: stored(`${key}_webp`, width, "image/webp"),
    avif: stored(`${key}_avif`, width, "image/avif")
  });
  return {
    thumbnail: nested("thumbnail", 156),
    small: nested("small", 500),
    medium: nested("medium", 750),
    large: nested("large", 1000)
  };
};

test("a compacted image keeps exactly the URL, width, size and type of each file", () => {
  const compact = compactImages(image(backfilled()));
  assert.equal(Object.keys(compact.formats).length, 17);
  for (const file of Object.values(compact.formats)) {
    assert.deepEqual(Object.keys(file).sort(), [
      "mime",
      "size",
      "url",
      "width"
    ]);
  }
  const nested = compactImages(image(legacy())).formats;
  assert.deepEqual(Object.keys(nested), ["thumbnail", "small", "medium"]);
  assert.deepEqual(Object.keys(nested.small.webp).sort(), [
    "mime",
    "size",
    "url",
    "width"
  ]);
});

test("the browser builds the same sources from the compacted image", () => {
  for (const formats of [backfilled(), legacy()]) {
    const full = image(formats);
    const compact = compactImages(full);
    assert.deepEqual(cmsImageSources(compact), cmsImageSources(full));
    for (const width of [56, 108, 144, 256, 600]) {
      assert.equal(cmsImageUrl(compact, width), cmsImageUrl(full, width));
    }
  }
});

test("only upload files are compacted; other data passes through unchanged", () => {
  const data = {
    products: {
      data: [
        {
          attributes: {
            name: "Wing",
            formats: { note: { label: "kept" } },
            previewImage: { data: { attributes: image(backfilled()) } }
          }
        }
      ]
    }
  };
  const compact = compactImages(data);
  const [{ attributes }] = compact.products.data;
  assert.equal(attributes.name, "Wing");
  assert.deepEqual(attributes.formats, { note: { label: "kept" } });
  assert.equal(attributes.previewImage.data.attributes.alternativeText, null);
  assert.equal(attributes.previewImage.data.attributes.width, 2000);
});

test("a fully converted image costs the browser under half of Strapi's record", () => {
  const full = JSON.stringify(image(backfilled())).length;
  const compact = JSON.stringify(compactImages(image(backfilled()))).length;
  assert.ok(compact < full / 2, `${compact} of ${full} bytes`);
});

// The largest production product (2026-12-08) is 3,805 bytes of JSON without its image files.
const LARGEST_PRODUCT_TEXT = 3805;

test("an article with the most products it can list is split into no more parts than the data cache stores", () => {
  const product = (index) => {
    const attributes = {
      name: `Product ${index}`,
      descriptionMarkdown: "",
      previewImage: { data: { attributes: image(backfilled()) } }
    };
    const base =
      JSON.stringify({ id: String(index), attributes }).length -
      JSON.stringify(attributes.previewImage.data.attributes.formats).length;
    attributes.descriptionMarkdown = "x".repeat(LARGEST_PRODUCT_TEXT - base);
    return { id: String(index), attributes };
  };
  const article = {
    articles: {
      data: [
        {
          attributes: {
            body: "x".repeat(60_000),
            cover: { data: { attributes: image(backfilled()) } },
            products: {
              data: Array.from({ length: 250 }, (_, i) => product(i))
            }
          }
        }
      ]
    }
  };
  const parts = splitStored(JSON.stringify(compactImages(article)));
  assert.ok(parts.length > 1, "the read is stored in parts");
  assert.ok(parts.length <= MAX_PARTS, `${parts.length} parts`);
});
