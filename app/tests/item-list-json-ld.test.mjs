import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const BASE = "https://hookahstore.com.ua";
const S3 = "https://strapi-hookah-images.s3.us-east-1.amazonaws.com";
const CDN = "https://d2l5za98n7intq.cloudfront.net";

const { cityItemListJsonLd, productItemListJsonLd } = createLoader({})(
  resolve(src, "utils/seo/itemListJsonLd.ts")
);

const relation = (attributes) => ({ data: { attributes } });
const product = (overrides = {}) => ({
  id: "1",
  attributes: {
    name: "Karma 0.2",
    compositeId: "12-karma-0-2",
    price: 4000,
    discount: 0,
    numberOf: 3,
    category: relation({ name: "hookah" }),
    brand: relation({ name: "Karma", slug: "karma" }),
    previewImage: relation({ url: `${S3}/karma.webp` }),
    ...overrides
  }
});

const list = (products, pagination = {}) => ({
  key: "test",
  products,
  pagination: { page: 1, pageSize: 24, pageCount: 1, total: 1, ...pagination }
});

const withBase = (t) => {
  const saved = process.env.NEXT_PUBLIC_BASE_URL;
  process.env.NEXT_PUBLIC_BASE_URL = BASE;
  t.after(() => {
    if (saved === undefined) delete process.env.NEXT_PUBLIC_BASE_URL;
    else process.env.NEXT_PUBLIC_BASE_URL = saved;
  });
};

test("a listing page names its products in order with their links and offers", (t) => {
  withBase(t);
  const bowl = product({
    name: "Oblako Mono",
    compositeId: "40-oblako-mono",
    price: 999,
    discount: 15,
    numberOf: 0,
    category: relation({ name: "accessory" }),
    type: relation({ slugType: "chasha" }),
    brand: relation({ name: "Oblako", slug: "oblako" }),
    previewImage: relation({ url: `${S3}/oblako.webp` })
  });
  const schema = productItemListJsonLd("ru", list([product(), bowl]));

  assert.equal(schema["@context"], "https://schema.org");
  assert.equal(schema["@type"], "ItemList");
  assert.equal(schema.numberOfItems, 2);
  assert.deepEqual(schema.itemListElement, [
    {
      "@type": "ListItem",
      position: 1,
      item: {
        "@type": "Product",
        name: "Karma 0.2",
        url: `${BASE}/ru/hookah/karma/12-karma-0-2`,
        image: `${CDN}/karma.webp`,
        offers: {
          "@type": "Offer",
          priceCurrency: "UAH",
          price: 4000,
          availability: "https://schema.org/InStock",
          itemCondition: "https://schema.org/NewCondition",
          url: `${BASE}/ru/hookah/karma/12-karma-0-2`
        }
      }
    },
    {
      "@type": "ListItem",
      position: 2,
      item: {
        "@type": "Product",
        name: "Oblako Mono",
        url: `${BASE}/ru/accessory/chasha/oblako/40-oblako-mono`,
        image: `${CDN}/oblako.webp`,
        offers: {
          "@type": "Offer",
          priceCurrency: "UAH",
          price: 849,
          availability: "https://schema.org/OutOfStock",
          itemCondition: "https://schema.org/NewCondition",
          url: `${BASE}/ru/accessory/chasha/oblako/40-oblako-mono`
        }
      }
    }
  ]);
});

test("a later page continues the positions of the pages before it", (t) => {
  withBase(t);
  const schema = productItemListJsonLd(
    "uk",
    list([product(), product({ compositeId: "13-karma-0-3" })], {
      page: 3,
      pageCount: 3,
      total: 50
    })
  );
  assert.deepEqual(
    schema.itemListElement.map(({ position }) => position),
    [49, 50]
  );
});

test("products without a page of their own are left out of the list", (t) => {
  withBase(t);
  const schema = productItemListJsonLd(
    "uk",
    list([
      product({ brand: { data: null } }),
      product({ name: "" }),
      product({ price: null }),
      product({ discount: 100 }),
      product({ previewImage: { data: null } }),
      product({ category: relation({ name: "accessory" }) }),
      product({ compositeId: "13-karma-0-3" })
    ])
  );
  assert.equal(schema.numberOfItems, 1);
  assert.deepEqual(
    schema.itemListElement.map(({ position, item }) => [position, item.url]),
    [[1, `${BASE}/uk/hookah/karma/13-karma-0-3`]]
  );
});

test("an empty, unreadable or unlinkable list gives no structured data", () => {
  assert.equal(productItemListJsonLd("uk", null), undefined);
  assert.equal(productItemListJsonLd("uk", undefined), undefined);
  assert.equal(productItemListJsonLd("uk", list([])), undefined);
  assert.equal(
    productItemListJsonLd("uk", list([product({ compositeId: undefined })])),
    undefined
  );
});

test("a mixed list keeps pods in order at their discounted price", (t) => {
  withBase(t);
  const pod = product({
    name: "Vaporesso XROS 4",
    compositeId: "70-xros-4",
    discount: 20,
    category: relation({ name: "pod" }),
    type: relation({ slugType: "pod-systemy" }),
    brand: relation({ name: "Vaporesso", slug: "vaporesso" })
  });
  const schema = productItemListJsonLd(
    "uk",
    list([pod, product({ discount: "10" })])
  );
  assert.equal(schema.numberOfItems, 2);
  assert.equal(schema.itemListElement[0].item.name, "Vaporesso XROS 4");
  assert.equal(schema.itemListElement[0].item.offers.price, 3200);
  assert.equal(schema.itemListElement[1].item.name, "Karma 0.2");
  assert.equal(schema.itemListElement[1].item.offers.price, 3600);
});

test("city lists keep only routable card URLs in order without offers", (t) => {
  withBase(t);
  const pod = product({
    category: relation({ name: "pod" }),
    type: relation({ slugType: "pod-systemy" }),
    brand: relation({ slug: "elf-bar" }),
    compositeId: "2359-elfx"
  });
  const list = cityItemListJsonLd("uk", [
    pod,
    product({ brand: null }),
    product()
  ]);
  assert.equal(list["@context"], "https://schema.org");
  assert.equal(list["@type"], "ItemList");
  assert.equal(list.numberOfItems, 2);
  assert.deepEqual(list.itemListElement, [
    {
      "@type": "ListItem",
      position: 1,
      url: BASE + "/uk/pod/pod-systemy/elf-bar/2359-elfx"
    },
    {
      "@type": "ListItem",
      position: 2,
      url: BASE + "/uk/hookah/karma/12-karma-0-2"
    }
  ]);
  assert.equal(cityItemListJsonLd("ru", []), undefined);
  assert.equal(
    cityItemListJsonLd("uk", [null, product({ compositeId: undefined })]),
    undefined
  );
  assert.equal(
    cityItemListJsonLd("ru", [pod]).itemListElement[0].url,
    BASE + "/ru/pod/pod-systemy/elf-bar/2359-elfx"
  );
});
