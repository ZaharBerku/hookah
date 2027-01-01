import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

// Render with the React build Next.js ships, where `preload` emits a <link>; React 18.2 has none.
const { addHookAliases } = appRequire("next/dist/server/require-hook");
const compiled = (name) => appRequire.resolve(`next/dist/compiled/${name}`);
addHookAliases([
  ["react", compiled("react")],
  ["react/jsx-runtime", compiled("react/jsx-runtime")],
  ["react-dom", compiled("react-dom")],
  ["react-dom/server", compiled("react-dom/server.node")]
]);

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");
assert.equal(typeof appRequire("react-dom").preload, "function");

const load = createLoader({
  "embla-carousel-react": {
    __esModule: true,
    default: () => [() => {}, undefined]
  },
  "@/componets/atoms": {
    Icon: () => null,
    get PreloadCmsImage() {
      return load(resolve(src, "componets/atoms/PreloadCmsImage/index.tsx"))
        .PreloadCmsImage;
    }
  },
  "@/componets/atoms/Icon": { Icon: () => null },
  "next-intl": { useTranslations: () => (key) => key },
  "@/componets/molecules": { PaginationButton: () => null },
  "@/hooks": { useImageDimensions: () => ({ width: 0, height: 0 }) },
  "next/link": {
    __esModule: true,
    default: ({ children, ...props }) =>
      React.createElement("a", props, children)
  }
});
const { Gallery } = load(resolve(src, "componets/organisms/Gallery/index.tsx"));
const { Image } = load(resolve(src, "componets/atoms/Image/index.tsx"));
const { ArticleCard, articleCardPriority } = load(
  resolve(src, "componets/molecules/ArticleCard/index.tsx")
);

const S3 = "https://strapi-hookah-images.s3.us-east-1.amazonaws.com";
const file = (name, width, mime) => ({ url: `${S3}/${name}`, width, mime });
const converted = {
  url: `${S3}/wing.jpg`,
  width: 1600,
  height: 1600,
  mime: "image/jpeg",
  formats: {
    thumbnail: file("thumbnail_wing.jpg", 156, "image/jpeg"),
    w400: file("w400_wing.webp", 400, "image/webp"),
    w800: file("w800_wing.webp", 800, "image/webp"),
    w400_avif: file("w400_avif_wing.avif", 400, "image/avif"),
    w800_avif: file("w800_avif_wing.avif", 800, "image/avif")
  }
};
const legacy = {
  url: `${S3}/old.png`,
  width: 1000,
  mime: "image/png",
  formats: {
    thumbnail: {
      origin: file("thumbnail_old.png", 156, "image/png"),
      webp: file("thumbnail_old.webp", 156, "image/webp")
    },
    small: {
      origin: file("small_old.png", 500, "image/png"),
      webp: file("small_old.webp", 500, "image/webp")
    }
  }
};
const plain = { url: `${S3}/plain.jpg`, width: 800, mime: "image/jpeg" };

const tags = (html, name) =>
  [...html.matchAll(new RegExp(`<${name} [^>]*>`, "g"))].map(([tag]) => tag);
const attr = (tag, name) => tag.match(new RegExp(` ${name}="([^"]*)"`))?.[1];
const preloads = (html) =>
  tags(html, "link").filter(
    (tag) => attr(tag, "rel") === "preload" && attr(tag, "as") === "image"
  );

// The preload must ask for exactly what the first <source> resolves to, or the browser fetches twice.
const assertPreloadsFirstSource = (html, type) => {
  const [link, ...rest] = preloads(html);
  assert.ok(link, "an image preload");
  assert.deepEqual(rest, []);
  const picture = [...html.matchAll(/<picture[^>]*>.*?<\/picture>/g)]
    .map(([markup]) => markup)
    .find((markup) => /fetchPriority="high"/.test(markup));
  const [source] = tags(picture, "source");
  assert.equal(attr(link, "type"), type);
  assert.equal(attr(source, "type"), type);
  assert.equal(attr(link, "imageSrcSet"), attr(source, "srcSet"));
  assert.equal(attr(link, "imageSizes"), attr(source, "sizes"));
  assert.equal(attr(link, "fetchPriority"), "high");
  return link;
};

const gallery = (images) =>
  renderToStaticMarkup(
    React.createElement(Gallery, {
      images: images.map((attributes) => ({ attributes })),
      name: "Wing"
    })
  );

test("the gallery preloads its first image once, as the AVIF source the browser picks", () => {
  for (const images of [[converted], [converted, legacy, plain]]) {
    const html = gallery(images);
    assertPreloadsFirstSource(html, "image/avif");
    assert.match(
      attr(preloads(html)[0], "imageSrcSet"),
      /w400_avif_wing\.avif 400w/
    );
  }
});

test("an older nested image is preloaded as its WebP source", () => {
  assertPreloadsFirstSource(gallery([legacy]), "image/webp");
});

test("an image without typed sources preloads the <img> candidates", () => {
  const html = gallery([plain]);
  const [link] = preloads(html);
  assert.equal(attr(link, "type"), undefined);
  assert.equal(attr(link, "href"), undefined);
  const [img] = tags(html, "img");
  assert.equal(attr(link, "imageSrcSet"), attr(img, "srcSet"));
});

const card = (fetchPriority) =>
  renderToStaticMarkup(
    React.createElement(Image, {
      image: converted,
      alt: "Wing",
      sizes: "(max-width: 767px) 9.125rem, 18.4375rem",
      fetchPriority,
      isLoaded: true
    })
  );

test("a card shown with high priority preloads the source it renders", () => {
  assertPreloadsFirstSource(card("high"), "image/avif");
  assert.deepEqual(preloads(card(undefined)), []);
});

const article = (index) =>
  renderToStaticMarkup(
    React.createElement(ArticleCard, {
      locale: "uk",
      guideLabel: "Guide",
      priority: articleCardPriority(index),
      article: {
        slug: `a-${index}`,
        title: "A",
        excerpt: null,
        publishedOn: "2026-12-01",
        cover: { data: { attributes: converted } }
      }
    })
  );

test("a blog card cover names the article for crawlers and is hidden from screen readers", () => {
  const [img] = tags(article(3), "img");
  assert.equal(attr(img, "alt"), "A");
  assert.equal(attr(img, "aria-hidden"), "true");
});

test("the first blog card loads eagerly with high priority and a preload", () => {
  const html = article(0);
  assertPreloadsFirstSource(html, "image/avif");
  const [img] = tags(html, "img");
  assert.equal(attr(img, "loading"), undefined);
  assert.equal(attr(img, "fetchPriority"), "high");
});

test("the rest of the first row loads eagerly, and later cards lazily", () => {
  for (const index of [1, 2]) {
    const html = article(index);
    assert.deepEqual(preloads(html), []);
    const [img] = tags(html, "img");
    assert.equal(attr(img, "loading"), undefined);
    assert.equal(attr(img, "fetchPriority"), undefined);
  }
  const later = article(3);
  assert.deepEqual(preloads(later), []);
  assert.equal(attr(tags(later, "img")[0], "loading"), "lazy");
});

test("only client components call the image preload", () => {
  const files = readdirSync(src, { recursive: true }).filter((file) =>
    /\.(ts|tsx)$/.test(file)
  );
  const serverCallers = files.filter((file) => {
    const text = readFileSync(resolve(src, file), "utf8");
    return (
      /\bpreloadCmsImage\b|ReactDOM\.preload|\bpreload\(/.test(text) &&
      !file.endsWith("preloadCmsImage.ts") &&
      !/^["']use client["']/.test(text.trimStart())
    );
  });
  assert.deepEqual(serverCallers, []);
});
