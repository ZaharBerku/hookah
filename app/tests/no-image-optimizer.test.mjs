import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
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
const NextImage = (props) =>
  React.createElement(
    "img",
    getImgProps(props, { defaultLoader, imgConf }).props
  );

const S3 = "https://strapi-hookah-images.s3.us-east-1.amazonaws.com";
const CDN = "https://d2l5za98n7intq.cloudfront.net";
const UPDATED_AT = "2026-12-08T10:00:00.000Z";
const V = Date.parse(UPDATED_AT).toString(36);

const png = {
  url: `${S3}/hookah_abc.png`,
  width: 1200,
  height: 1200,
  size: 500,
  updatedAt: UPDATED_AT,
  formats: {
    thumbnail: { url: `${S3}/thumbnail_hookah_abc.png`, width: 156, size: 30 },
    small: { url: `${S3}/small_hookah_abc.png`, width: 500, size: 150 }
  }
};

const load = (path, stubs = {}) =>
  createLoader({
    "next/image": { __esModule: true, default: NextImage },
    "@/utils/navigation": {
      Link: ({ children, ...props }) =>
        React.createElement("a", props, children)
    },
    "@/componets/atoms/Icon": { Icon: () => null },
    ...stubs
  })(resolve(src, path));

const html = (element) => renderToStaticMarkup(element);

test("product cards, gallery and thumbnails render no image optimizer URL", () => {
  const { Image } = load("componets/atoms/Image/index.tsx");
  const { Gallery } = load("componets/organisms/Gallery/index.tsx", {
    "embla-carousel-react": {
      __esModule: true,
      default: () => [() => {}, undefined]
    },
    "@/componets/atoms": { Icon: () => null },
    "next-intl": { useTranslations: () => (key) => key },
    "@/componets/molecules": { PaginationButton: () => null },
    "@/hooks": { useImageDimensions: () => ({ width: 0, height: 0 }) }
  });
  const { Color } = load("componets/molecules/Color/index.tsx");
  const { DynamicLinkListList } = load(
    "componets/molecules/DynamicLinkListList/index.tsx"
  );
  const { ArticleCard } = load("componets/molecules/ArticleCard/index.tsx");

  const rendered = [
    html(React.createElement(Image, { image: png, alt: "Hookah" })),
    html(
      React.createElement(Gallery, {
        images: [{ attributes: png }, { attributes: png }],
        name: "Hookah"
      })
    ),
    html(
      React.createElement(Color, {
        href: "/hookah/a/1",
        color: "#000",
        name: "Black",
        isSelected: false,
        imageData: png
      })
    ),
    html(
      React.createElement(DynamicLinkListList, {
        category: "hookah",
        list: [
          {
            id: "1",
            attributes: {
              name: "Kaloud",
              slug: "kaloud",
              logo: {
                data: {
                  attributes: { url: `${S3}/logo.png`, updatedAt: UPDATED_AT }
                }
              }
            }
          }
        ]
      })
    ),
    html(
      React.createElement(ArticleCard, {
        locale: "uk",
        article: {
          slug: "a",
          title: "A",
          excerpt: null,
          publishedOn: "2026-12-01",
          cover: { data: { attributes: png } }
        }
      })
    )
  ];

  for (const markup of rendered) {
    assert.match(markup, /<img /);
    assert.doesNotMatch(markup, /_next\/image/);
    assert.doesNotMatch(markup, /amazonaws/);
  }
  assert.match(
    rendered[2],
    new RegExp(`src="${CDN}/thumbnail_hookah_abc.png\\?v=${V}"`)
  );
  assert.match(rendered[3], new RegExp(`src="${CDN}/logo.png\\?v=${V}"`));
});

test("no source file asks Next.js to optimize an image", () => {
  const files = readdirSync(src, { recursive: true }).filter((file) =>
    /\.(ts|tsx)$/.test(file)
  );
  const offenders = files.filter((file) =>
    /getImageProps|_next\/image|unoptimized=\{false\}/.test(
      readFileSync(join(src, file), "utf8")
    )
  );
  assert.deepEqual(offenders, []);
  assert.equal(nextConfig.images.unoptimized, true);
});
