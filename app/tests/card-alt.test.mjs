import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");

const S3 = "https://strapi-hookah-images.s3.us-east-1.amazonaws.com";
const load = createLoader({
  "@/componets/atoms/Icon": { Icon: () => null },
  "@/hooks/useListView": { useListView: () => "grid" },
  "@/utils/helpers": { isInStock: () => true, saveScrollTarget: () => {} },
  "@/utils/navigation": {
    Link: ({ children, ...props }) => React.createElement("a", props, children)
  },
  "./CardBody": { CardBody: () => null },
  "./CardFooter": { CardFooter: () => null },
  "./DisabledCape": { DisabledCape: () => null }
});
const { CardHeader } = load(
  resolve(src, "componets/organisms/Card/CardHeader.tsx")
);
const { default: Card } = load(
  resolve(src, "componets/organisms/Card/index.tsx")
);

const imgTags = (html) =>
  [...html.matchAll(/<img [^>]*>/g)].map(([tag]) => tag);
const altOf = (tag) => tag.match(/ alt="([^"]*)"/)?.[1];

test("the no-JavaScript card image carries the product name", () => {
  const html = renderToStaticMarkup(
    React.createElement(CardHeader, {
      image: { src: "/image.webp", alt: "Тютюн Molfar 100 г" },
      cmsImage: { url: "/image.webp" },
      showImage: false
    })
  );
  assert.match(html, /<noscript /);
  const [img] = imgTags(html);
  assert.match(img, /src="\/image\.webp"/);
  assert.equal(altOf(img), "Тютюн Molfar 100 г");
});

test("assistive technology gets the label and not the no-JavaScript image", () => {
  const html = renderToStaticMarkup(
    React.createElement(CardHeader, {
      image: { src: "/image.webp", alt: "Тютюн Molfar 100 г" },
      cmsImage: { url: "/image.webp" },
      showImage: false
    })
  );
  assert.match(
    html,
    /<span class="sr-only" role="img" aria-label="Тютюн Molfar 100 г"><\/span><noscript aria-hidden="true"><img /
  );
});

const productCard = (alternativeText) =>
  renderToStaticMarkup(
    React.createElement(Card, {
      card: {
        id: "1",
        attributes: {
          name: "Кальян Hornet Wing",
          price: 2000,
          discount: 0,
          numberOf: 3,
          compositeId: "443-wing",
          slug: "kalyan-hornet-wing",
          category: { data: { attributes: { name: "hookah" } } },
          brand: { data: { attributes: { slug: "hornet" } } },
          previewImage: {
            data: {
              attributes: {
                url: `${S3}/wing.jpg`,
                width: 1600,
                mime: "image/jpeg",
                alternativeText,
                formats: {
                  w400: {
                    url: `${S3}/w400_wing.webp`,
                    width: 400,
                    mime: "image/webp"
                  }
                }
              }
            }
          }
        }
      }
    })
  );

test("a product card image describes the product", () => {
  const [img] = imgTags(productCard(null));
  assert.equal(altOf(img), "Кальян Hornet Wing");
  assert.match(img, /srcSet="[^"]*w400_wing\.webp 400w/);
  assert.equal(
    altOf(imgTags(productCard("Кальян Hornet Wing у чорному кольорі"))[0]),
    "Кальян Hornet Wing у чорному кольорі"
  );
});

test("a file-name alt on a product card falls back to the product name", () => {
  for (const alt of ["kalyan-hornet-wing", "IMG_2041", "wing.jpg", "  "]) {
    assert.equal(
      altOf(imgTags(productCard(alt))[0]),
      "Кальян Hornet Wing",
      alt
    );
  }
});
