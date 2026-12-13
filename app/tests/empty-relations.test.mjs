import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");

const relation = (attributes) => ({ data: { attributes } });

test("a card links without a type when Strapi returns the empty relation as null", () => {
  const links = [];
  const Card = createLoader({
    "@/utils/helpers": { isInStock: () => true, saveScrollTarget: () => {} },
    "@/utils/navigation": {
      Link: ({ href, children }) => {
        links.push(href);
        return React.createElement("a", { href }, children);
      }
    },
    "./CardBody": { CardBody: () => null },
    "./CardFooter": { CardFooter: () => null },
    "./CardHeader": {
      CardHeader: ({ image }) =>
        React.createElement("img", { src: image.src, alt: image.alt })
    },
    "./DisabledCape": { DisabledCape: () => null }
  })(resolve(src, "componets/organisms/Card/index.tsx")).default;

  const card = (attributes) => ({
    id: "1",
    attributes: {
      name: "Molfar Pear",
      compositeId: "7-molfar-pear",
      numberOf: 3,
      category: relation({ name: "tobacco" }),
      brand: relation({ slug: "molfar" }),
      previewImage: relation({ url: "/pear.webp", alternativeText: "Pear" }),
      type: null,
      ...attributes
    }
  });

  const html = renderToStaticMarkup(
    React.createElement(Card, { card: card() })
  );
  assert.equal(links.at(-1), "/tobacco/molfar/7-molfar-pear");
  assert.match(html, /src="\/pear.webp"/);
  assert.match(
    renderToStaticMarkup(
      React.createElement(Card, { card: card({ previewImage: null }) })
    ),
    /src="\/images\/product-placeholder.svg" alt="Molfar Pear"/
  );

  const before = links.length;
  for (const broken of [{ brand: null }, { category: null }]) {
    const markup = renderToStaticMarkup(
      React.createElement(Card, { card: card(broken) })
    );
    assert.match(markup, /src="\/pear.webp"/);
    assert.doesNotMatch(markup, /undefined/);
  }
  assert.equal(links.length, before);
});

test("a cart card without a product page renders without a link", () => {
  const links = [];
  const CartCard = createLoader({
    "@/componets/atoms": {
      Typography: ({ text }) => React.createElement("span", null, text),
      Button: ({ children }) => React.createElement("button", null, children),
      Icon: () => null
    },
    "@/componets/molecules": { Counter: () => null },
    "@/hooks": { useStores: () => ({ modal: {} }) },
    "next-intl": { useTranslations: () => (key) => key },
    "@/utils/navigation": {
      Link: ({ href, children }) => {
        links.push(href);
        return React.createElement("a", { href }, children);
      }
    }
  })(resolve(src, "componets/organisms/CartCard/index.tsx")).CartCard;
  const render = (href) =>
    renderToStaticMarkup(
      React.createElement(CartCard, {
        compositeId: "7-molfar-pear",
        image: { cmsImage: { url: "/pear.webp" } },
        name: "Molfar Pear",
        price: 100,
        discount: 0,
        quantity: 1,
        availabilityQuantity: 3,
        href
      })
    );

  assert.match(render(undefined), /Molfar Pear/);
  assert.deepEqual(links, []);
  assert.match(
    renderToStaticMarkup(
      React.createElement(CartCard, {
        compositeId: "7-molfar-pear",
        image: {},
        name: "Molfar Pear",
        price: 100,
        discount: 0,
        quantity: 1,
        availabilityQuantity: 3
      })
    ),
    /product-placeholder\.svg/
  );
  render("/tobacco/molfar/7-molfar-pear");
  assert.deepEqual(links, [
    "/tobacco/molfar/7-molfar-pear",
    "/tobacco/molfar/7-molfar-pear"
  ]);
});

test("the product gallery skips a preview image that Strapi returns as null", () => {
  const galleries = [];
  const { ProductOverviewWithGallerySection } = createLoader({
    "@/componets/organisms/Gallery": {
      Gallery: ({ images }) => {
        galleries.push(images);
        return null;
      }
    },
    "@/componets/organisms/ProductOverview": { ProductOverview: () => null }
  })(
    resolve(
      src,
      "componets/organisms/ProductOverviewWithGallerySection/index.tsx"
    )
  );
  const render = (attributes) =>
    renderToStaticMarkup(
      React.createElement(ProductOverviewWithGallerySection, {
        data: { id: "1", attributes }
      })
    );

  const photo = { attributes: { url: "/photo.webp" } };
  render({ previewImage: null, gallery: { data: [photo] } });
  assert.deepEqual(galleries.at(-1), [photo]);

  const before = galleries.length;
  for (const gallery of [{ data: [] }, null]) {
    assert.doesNotThrow(() => render({ previewImage: null, gallery }));
  }
  assert.equal(galleries.length, before);

  const preview = { attributes: { url: "/preview.webp" } };
  render({ previewImage: { data: preview }, gallery: { data: [photo] } });
  assert.deepEqual(galleries.at(-1), [preview, photo]);
});
