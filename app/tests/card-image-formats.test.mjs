import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const { getImgProps } = appRequire("next/dist/shared/lib/get-img-props");
const { imageConfigDefault } = appRequire("next/dist/shared/lib/image-config");
const { default: defaultLoader } = appRequire(
  "next/dist/shared/lib/image-loader"
);
const { default: nextConfig } = await import("../next.config.mjs");

// The build inlines the image config into next/image; outside a build it has to be passed in.
const imgConf = { ...imageConfigDefault, ...nextConfig.images };
const { Image } = createLoader({
  "next/image": {
    getImageProps: (props) => getImgProps(props, { defaultLoader, imgConf })
  }
})(resolve(src, "componets/atoms/Image/index.tsx"));

const S3 = "https://strapi-hookah-images.s3.us-east-1.amazonaws.com";
const CDN = "https://d2l5za98n7intq.cloudfront.net";
const SIZES = "(max-width: 767px) 12.375rem, 18.4375rem";

const flat = (hash, ext, widths) =>
  Object.fromEntries(
    Object.entries(widths).map(([key, width]) => [
      key,
      {
        url: `${S3}/${key}_${hash}${ext}`,
        width,
        height: width,
        mime: "image/jpeg",
        ext
      }
    ])
  );

const render = (props) =>
  renderToStaticMarkup(
    React.createElement(Image, {
      alt: "Кальян Hornet Wing",
      sizes: SIZES,
      isLoaded: true,
      ...props
    })
  );

test("a JPEG card offers Strapi's thumbnail and small variants from the CDN", () => {
  const html = render({
    fallbackSrc: `${S3}/wing_abc.jpg`,
    formats: flat("wing_abc", ".jpg", {
      thumbnail: 156,
      small: 500,
      medium: 750,
      large: 1000
    })
  });

  assert.match(
    html,
    new RegExp(
      `<source srcSet="${CDN}/thumbnail_wing_abc.jpg 156w, ${CDN}/small_wing_abc.jpg 500w" sizes="[^"]+"/>`
    )
  );
  assert.doesNotMatch(html, /amazonaws/);
  assert.match(html, new RegExp(`<img src="${CDN}/wing_abc.jpg"`));
  assert.match(html, /alt="Кальян Hornet Wing"/);
});

test("the large card variant uses the medium format from the CDN", () => {
  const html = render({
    isBig: true,
    fallbackSrc: `${CDN}/wing_abc.jpg`,
    formats: flat("wing_abc", ".jpg", {
      thumbnail: 156,
      small: 500,
      medium: 750
    })
  });

  assert.match(
    html,
    new RegExp(`<source srcSet="${CDN}/medium_wing_abc.jpg 750w"`)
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

  const html = render({ fallbackSrc: `${S3}/o.jpg`, formats: nested });

  assert.match(
    html,
    new RegExp(
      `<source srcSet="${CDN}/t.webp 156w, ${CDN}/s.webp 500w" sizes="[^"]+" type="image/webp"/>`
    )
  );
  assert.match(
    html,
    new RegExp(`<source srcSet="${CDN}/t.jpg 156w, ${CDN}/s.jpg 500w"`)
  );
});

test("an image without a small variant falls back to the original", () => {
  const html = render({
    fallbackSrc: `${CDN}/tiny_abc.jpg`,
    formats: flat("tiny_abc", ".jpg", { thumbnail: 156 })
  });

  assert.doesNotMatch(html, /<picture/);
  assert.match(html, new RegExp(`<img src="${CDN}/tiny_abc.jpg"`));
});

for (const ext of [".png", ".gif"]) {
  test(`a ${ext} card goes through the image optimizer instead of its raw variants`, () => {
    const html = render({
      fallbackSrc: `${S3}/catalog_abc${ext}`,
      formats: flat("catalog_abc", ext, {
        thumbnail: 156,
        small: 500,
        medium: 750
      })
    });

    const encoded = encodeURIComponent(`${CDN}/catalog_abc${ext}`);
    assert.doesNotMatch(html, /<picture|<source/);
    assert.doesNotMatch(html, new RegExp(`small_catalog_abc\\${ext}`));
    assert.match(
      html,
      new RegExp(
        `srcSet="/_next/image\\?url=${encoded}&amp;w=\\d+&amp;q=75 \\d+w`
      )
    );
    assert.match(html, new RegExp(`sizes="${SIZES.replace(/[()]/g, "\\$&")}"`));
    assert.match(html, /alt="Кальян Hornet Wing"/);
  });
}

test("the local placeholder is served as is", () => {
  const html = render({ fallbackSrc: "/images/avatar.webp", formats: null });

  assert.match(html, /<img src="\/images\/avatar\.webp"/);
  assert.doesNotMatch(html, /srcSet/);
});
