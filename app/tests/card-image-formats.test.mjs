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

test("a JPEG card offers every Strapi size and the original from the CDN", () => {
  const html = render({
    url: `${S3}/wing_abc.jpg`,
    width: 1600,
    height: 1600,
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
      `${CDN}/thumbnail_wing_abc.jpg 156w`,
      `${CDN}/small_wing_abc.jpg 500w`,
      `${CDN}/medium_wing_abc.jpg 750w`,
      `${CDN}/large_wing_abc.jpg 1000w`,
      `${CDN}/wing_abc.jpg 1600w`
    ].join(", ")
  );
  assert.doesNotMatch(html, /amazonaws/);
  assert.match(html, new RegExp(`<img src="${CDN}/wing_abc.jpg\\"`));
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

test("an older nested `large` size is never offered, since it was never stored", () => {
  const nested = (key, width) => ({
    webp: { url: `${S3}/images/${key}/x.webp`, width },
    origin: { url: `${S3}/images/${key}/x.png`, width }
  });
  const html = render({
    url: `${S3}/x.png`,
    formats: {
      thumbnail: nested("thumbnail", 156),
      small: nested("small", 500),
      medium: nested("medium", 750),
      large: nested("large", 1000)
    }
  });

  assert.doesNotMatch(html, /images\/large/);
  assert.match(html, /images\/medium\/x\.webp 750w/);
});

test("a PNG card uses Strapi's resized files and drops those heavier than a wider one", () => {
  const html = render({
    url: `${S3}/catalog_abc.png`,
    width: 1200,
    size: 300,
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
      `${CDN}/thumbnail_catalog_abc.png 156w`,
      `${CDN}/medium_catalog_abc.png 750w`,
      `${CDN}/catalog_abc.png 1200w`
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
  const html = render({ url: "/images/product-placeholder.svg" });

  assert.match(html, /<img src="\/images\/product-placeholder\.svg"/);
  assert.doesNotMatch(html, /srcSet|<picture/);
});

test("the storefront never sends images through the Next.js image optimizer", () => {
  assert.equal(nextConfig.images.unoptimized, true);
  assert.equal(nextConfig.images.minimumCacheTTL, undefined);
});

test("AVIF twins come first, and the WebP widths without a twin stay in the fallback", () => {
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
      `${CDN}/avif_w600_glass_abc.avif 600w`,
      `${CDN}/avif_w1600_glass_abc.avif 1600w`
    ].join(", ")
  );
  assert.equal(
    srcSetOf(html),
    [
      `${CDN}/thumbnail_glass_abc.webp 156w`,
      `${CDN}/w200_glass_abc.webp 200w`,
      `${CDN}/w600_glass_abc.webp 600w`,
      `${CDN}/w1600_glass_abc.webp 1600w`,
      `${CDN}/glass_abc.webp 2000w`
    ].join(", ")
  );
  assert.doesNotMatch(html, /_next\/image/);
});

const sourceOf = (html, type) =>
  html.match(
    new RegExp(`<source srcSet="([^"]+)" sizes="[^"]+" type="${type}"/>`)
  )?.[1];

test("older nested formats list AVIF twins, then WebP with every stored width, then the fallback", () => {
  const nested = (key, width) => ({
    origin: { url: `${S3}/${key}.jpg`, width, mime: "image/jpeg" },
    webp: { url: `${S3}/${key}.webp`, width, mime: "image/webp" },
    avif: { url: `${S3}/${key}.avif`, width, mime: "image/avif" }
  });
  const html = render({
    url: `${S3}/o.jpg`,
    width: 1600,
    mime: "image/jpeg",
    formats: {
      thumbnail: nested("t", 156),
      small: nested("s", 500),
      medium: nested("m", 750)
    }
  });
  const avifAt = html.indexOf('type="image/avif"');
  const webpAt = html.indexOf('type="image/webp"');
  assert.ok(avifAt > 0 && avifAt < webpAt && webpAt < html.indexOf("<img "));
  assert.equal(
    sourceOf(html, "image/avif"),
    `${CDN}/t.avif 156w, ${CDN}/s.avif 500w, ${CDN}/m.avif 750w`
  );
  assert.equal(
    sourceOf(html, "image/webp"),
    `${CDN}/t.webp 156w, ${CDN}/s.webp 500w, ${CDN}/m.webp 750w, ${CDN}/o.jpg 1600w`
  );
  assert.equal(
    srcSetOf(html),
    `${CDN}/t.jpg 156w, ${CDN}/s.jpg 500w, ${CDN}/m.jpg 750w, ${CDN}/o.jpg 1600w`
  );
});

test("an AVIF original without AVIF twins is not every AVIF browser's only file", () => {
  const html = render({
    url: `${S3}/glass.avif`,
    width: 1600,
    mime: "image/avif",
    formats: {
      w400: { url: `${S3}/w400_glass.webp`, width: 400, mime: "image/webp" },
      w800: { url: `${S3}/w800_glass.webp`, width: 800, mime: "image/webp" }
    }
  });
  assert.doesNotMatch(html, /type="image\/avif"|glass\.avif/);
  assert.equal(
    srcSetOf(html),
    `${CDN}/w400_glass.webp 400w, ${CDN}/w800_glass.webp 800w`
  );
  assert.match(html, new RegExp(`<img src="${CDN}/w800_glass.webp"`));
});

test("the file type comes from the stored MIME type, never from the extension", () => {
  const html = render({
    url: `${S3}/cup.png`,
    width: 1200,
    mime: "image/webp",
    formats: {
      w400: { url: `${S3}/w400_cup.png`, width: 400, mime: "image/avif" },
      w600: { url: `${S3}/w600_cup.avif`, width: 600, mime: "image/webp" }
    }
  });
  assert.equal(sourceOf(html, "image/avif"), `${CDN}/w400_cup.png 400w`);
  assert.equal(
    srcSetOf(html),
    `${CDN}/w600_cup.avif 600w, ${CDN}/cup.png 1200w`
  );
});

test("the AVIF source holds only AVIF files, even when the original is wider than every twin", () => {
  const file = (name, width, mime) => ({
    url: `${S3}/${name}`,
    width,
    size: width / 10,
    mime
  });
  const html = render({
    url: `${S3}/hose.webp`,
    width: 900,
    size: 95,
    mime: "image/webp",
    formats: {
      thumbnail: file("thumbnail_hose.webp", 156, "image/webp"),
      w400: file("w400_hose.webp", 400, "image/webp"),
      w800: file("w800_hose.webp", 800, "image/webp"),
      thumbnail_avif: file("avif_thumbnail_hose.avif", 156, "image/avif"),
      w400_avif: file("avif_w400_hose.avif", 400, "image/avif"),
      w800_avif: file("avif_w800_hose.avif", 800, "image/avif")
    }
  });
  assert.equal(
    sourceOf(html, "image/avif"),
    [
      `${CDN}/avif_thumbnail_hose.avif 156w`,
      `${CDN}/avif_w400_hose.avif 400w`,
      `${CDN}/avif_w800_hose.avif 800w`
    ].join(", ")
  );
  assert.match(srcSetOf(html), new RegExp(`${CDN}/hose\\.webp 900w$`));
});
