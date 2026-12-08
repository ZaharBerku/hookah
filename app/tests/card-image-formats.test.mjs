import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");

const { default: nextConfig } = await import("../next.config.mjs");
const { Image } = createLoader({})(
  resolve(src, "componets/atoms/Image/index.tsx")
);

const S3 = "https://strapi-hookah-images.s3.us-east-1.amazonaws.com";
const CDN = "https://d2l5za98n7intq.cloudfront.net";
const SIZES = "(max-width: 767px) 12.375rem, 18.4375rem";
const UPDATED_AT = "2026-12-08T10:00:00.000Z";
const V = Date.parse(UPDATED_AT).toString(36);

const flat = (hash, ext, widths, sizes = {}) =>
  Object.fromEntries(
    Object.entries(widths).map(([key, width]) => [
      key,
      {
        url: `${S3}/${key}_${hash}${ext}`,
        width,
        height: width,
        size: sizes[key],
        mime: ext === ".png" ? "image/png" : "image/jpeg",
        ext
      }
    ])
  );

const render = (image) =>
  renderToStaticMarkup(
    React.createElement(Image, {
      alt: "Кальян Hornet Wing",
      sizes: SIZES,
      isLoaded: true,
      image
    })
  );

const srcSetOf = (html) => html.match(/<img [^>]*srcSet="([^"]+)"/)?.[1];

test("a JPEG card offers every Strapi size and the original, versioned, from the CDN", () => {
  const html = render({
    url: `${S3}/wing_abc.jpg`,
    width: 1600,
    height: 1600,
    updatedAt: UPDATED_AT,
    formats: flat("wing_abc", ".jpg", {
      thumbnail: 156,
      small: 500,
      medium: 750,
      large: 1000
    })
  });

  assert.equal(
    srcSetOf(html),
    [
      `${CDN}/thumbnail_wing_abc.jpg?v=${V} 156w`,
      `${CDN}/small_wing_abc.jpg?v=${V} 500w`,
      `${CDN}/medium_wing_abc.jpg?v=${V} 750w`,
      `${CDN}/large_wing_abc.jpg?v=${V} 1000w`,
      `${CDN}/wing_abc.jpg?v=${V} 1600w`
    ].join(", ")
  );
  assert.doesNotMatch(html, /amazonaws/);
  assert.match(html, new RegExp(`<img src="${CDN}/wing_abc.jpg\\?v=${V}"`));
  assert.match(html, /alt="Кальян Hornet Wing"/);
});

test("a phone at 3x in the grid and in the large view finds a wide enough candidate", () => {
  const html = render({
    url: `${S3}/wing_abc.jpg`,
    width: 1600,
    formats: flat("wing_abc", ".jpg", {
      thumbnail: 156,
      small: 500,
      medium: 750,
      large: 1000
    })
  });
  const widths = srcSetOf(html)
    .split(", ")
    .map((candidate) => Number(candidate.split(" ")[1].slice(0, -1)));
  // 12.375rem at 3x is 594 px; 100vw of a 412 px phone at 3x is 1236 px.
  assert.ok(widths.some((width) => width >= 594));
  assert.ok(widths.some((width) => width >= 1236));
});

test("missing sizes are skipped instead of dropping the whole set", () => {
  const html = render({
    url: `${S3}/tiny_abc.jpg`,
    width: 640,
    formats: flat("tiny_abc", ".jpg", { thumbnail: 156, medium: 750 })
  });

  assert.equal(
    srcSetOf(html),
    `${CDN}/thumbnail_tiny_abc.jpg 156w, ${CDN}/tiny_abc.jpg 640w, ${CDN}/medium_tiny_abc.jpg 750w`
  );
});

test("an image with only a thumbnail still lists it next to the original", () => {
  const html = render({
    url: `${CDN}/tiny_abc.jpg`,
    width: 200,
    formats: flat("tiny_abc", ".jpg", { thumbnail: 156 })
  });

  assert.equal(
    srcSetOf(html),
    `${CDN}/thumbnail_tiny_abc.jpg 156w, ${CDN}/tiny_abc.jpg 200w`
  );
});

test("the older nested formats still produce typed sources", () => {
  const nested = {
    thumbnail: {
      webp: { url: `${S3}/t.webp`, width: 156 },
      origin: { url: `${S3}/t.jpg`, width: 156 }
    },
    small: {
      webp: { url: `${S3}/s.webp`, width: 500 },
      origin: { url: `${S3}/s.jpg`, width: 500 }
    }
  };

  const html = render({ url: `${S3}/o.jpg`, formats: nested });

  assert.match(
    html,
    new RegExp(
      `<source srcSet="${CDN}/t.webp 156w, ${CDN}/s.webp 500w" sizes="[^"]+" type="image/webp"/>`
    )
  );
  assert.equal(srcSetOf(html), `${CDN}/t.jpg 156w, ${CDN}/s.jpg 500w`);
});

test("a PNG card uses Strapi's resized files and drops those heavier than a wider one", () => {
  const html = render({
    url: `${S3}/catalog_abc.png`,
    width: 1200,
    size: 300,
    updatedAt: UPDATED_AT,
    formats: flat(
      "catalog_abc",
      ".png",
      { thumbnail: 156, small: 500, medium: 750, large: 1000 },
      { thumbnail: 20, small: 120, medium: 90, large: 310 }
    )
  });

  assert.equal(
    srcSetOf(html),
    [
      `${CDN}/thumbnail_catalog_abc.png?v=${V} 156w`,
      `${CDN}/medium_catalog_abc.png?v=${V} 750w`,
      `${CDN}/catalog_abc.png?v=${V} 1200w`
    ].join(", ")
  );
  assert.doesNotMatch(html, /_next\/image/);
});

test("a resized file is never shipped when it outweighs the original", () => {
  const html = render({
    url: `${S3}/flat_abc.png`,
    width: 800,
    size: 40,
    formats: flat(
      "flat_abc",
      ".png",
      { thumbnail: 156, small: 500, medium: 750 },
      { thumbnail: 12, small: 45, medium: 60 }
    )
  });

  assert.equal(
    srcSetOf(html),
    `${CDN}/thumbnail_flat_abc.png 156w, ${CDN}/flat_abc.png 800w`
  );
});

test("the local placeholder is served as is", () => {
  const html = render({ url: "/images/avatar.webp" });

  assert.match(html, /<img src="\/images\/avatar\.webp"/);
  assert.doesNotMatch(html, /srcSet|<picture/);
});

test("the storefront never sends images through the Next.js image optimizer", () => {
  assert.equal(nextConfig.images.unoptimized, true);
  assert.equal(nextConfig.images.minimumCacheTTL, undefined);
});

test("versionImageUrl appends the file's updatedAt and leaves unknown dates alone", () => {
  const { versionImageUrl } = createLoader({})(
    resolve(src, "utils/helpers/cmsImage.ts")
  );
  assert.equal(
    versionImageUrl(`${CDN}/a.jpg`, UPDATED_AT),
    `${CDN}/a.jpg?v=${V}`
  );
  assert.equal(
    versionImageUrl(`${CDN}/a.jpg?x=1`, UPDATED_AT),
    `${CDN}/a.jpg?x=1&v=${V}`
  );
  assert.equal(versionImageUrl(`${CDN}/a.jpg`, null), `${CDN}/a.jpg`);
  assert.equal(versionImageUrl(`${CDN}/a.jpg`, "not a date"), `${CDN}/a.jpg`);
  assert.notEqual(
    versionImageUrl(`${CDN}/a.jpg`, "2026-12-08T10:00:01.000Z"),
    versionImageUrl(`${CDN}/a.jpg`, UPDATED_AT)
  );
});

test("AVIF twins come first, and a width without one keeps its WebP file", () => {
  const webp = (key, width, size) => ({
    url: `${S3}/${key}_glass_abc.webp`,
    width,
    size,
    mime: "image/webp"
  });
  const avif = (key, width, size) => ({
    url: `${S3}/avif_${key}_glass_abc.avif`,
    width,
    size,
    mime: "image/avif"
  });
  const html = render({
    url: `${S3}/glass_abc.webp`,
    width: 2000,
    size: 400,
    updatedAt: UPDATED_AT,
    formats: {
      thumbnail: webp("thumbnail", 156, 6),
      w200: webp("w200", 200, 9),
      w600: webp("w600", 600, 40),
      w1600: webp("w1600", 1600, 210),
      w600_avif: avif("w600", 600, 31),
      w1600_avif: avif("w1600", 1600, 160)
    }
  });

  const avifSource = html.match(
    /<source srcSet="([^"]+)" sizes="[^"]+" type="image\/avif"\/>/
  );
  assert.ok(avifSource, "an AVIF source");
  assert.ok(html.indexOf('type="image/avif"') < html.indexOf("<img "));
  assert.equal(
    avifSource[1],
    [
      `${CDN}/thumbnail_glass_abc.webp?v=${V} 156w`,
      `${CDN}/w200_glass_abc.webp?v=${V} 200w`,
      `${CDN}/avif_w600_glass_abc.avif?v=${V} 600w`,
      `${CDN}/avif_w1600_glass_abc.avif?v=${V} 1600w`,
      `${CDN}/glass_abc.webp?v=${V} 2000w`
    ].join(", ")
  );
  assert.equal(
    srcSetOf(html),
    [
      `${CDN}/thumbnail_glass_abc.webp?v=${V} 156w`,
      `${CDN}/w200_glass_abc.webp?v=${V} 200w`,
      `${CDN}/w600_glass_abc.webp?v=${V} 600w`,
      `${CDN}/w1600_glass_abc.webp?v=${V} 1600w`,
      `${CDN}/glass_abc.webp?v=${V} 2000w`
    ].join(", ")
  );
  assert.doesNotMatch(html, /_next\/image/);
});
