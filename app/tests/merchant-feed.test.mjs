import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const load = createLoader({});
const { MERCHANT_FEED_TYPES } = load(
  resolve(src, "utils/catalog/merchantFeedTypes.ts")
);
const {
  buildMerchantFeedItems,
  escapeXml,
  renderMerchantFeed,
  toMerchantFeedItem
} = load(resolve(src, "utils/seo/merchantFeed.ts"));
const { buildProductJsonLd } = load(resolve(src, "utils/seo/productJsonLd.ts"));
const { GET_MERCHANT_FEED_PRODUCTS_QUERY } = load(
  resolve(src, "query/merchantFeed.ts")
);
const { print } = appRequire("graphql");

const S3 = "https://strapi-hookah-images.s3.us-east-1.amazonaws.com";
const CDN = "https://d2l5za98n7intq.cloudfront.net";

const product = (overrides = {}) => ({
  name: "Щипці Gramm",
  compositeId: "1579-shhiptsi-gramm",
  price: 1050,
  discount: 0,
  numberOf: 3,
  descriptionMarkdown: "Сталеві **щипці** для вугілля.\n\nДовжина 20 см.",
  descriptions: null,
  previewImage: { data: { attributes: { url: `${S3}/main.webp` } } },
  gallery: { data: [] },
  brand: { data: { attributes: { name: "Gramm", slug: "gramm" } } },
  category: { data: { attributes: { name: "accessory" } } },
  type: { data: { attributes: { slugType: "shhipczi" } } },
  ...overrides
});

const ofType = (slugType, compositeId = "1579-item") =>
  product({ compositeId, type: { data: { attributes: { slugType } } } });

test("an allowed accessory becomes a full feed item", () => {
  const item = toMerchantFeedItem(
    product({
      gallery: {
        data: [
          { attributes: { url: `${S3}/main.webp` } },
          { attributes: { url: `${S3}/side.webp` } }
        ]
      }
    })
  );
  assert.deepEqual(item, {
    id: "1579",
    title: "Щипці Gramm",
    description: "Сталеві щипці для вугілля. Довжина 20 см.",
    link: "https://hookahstore.com.ua/uk/accessory/shhipczi/gramm/1579-shhiptsi-gramm",
    imageLink: `${CDN}/main.webp`,
    additionalImageLinks: [`${CDN}/side.webp`],
    price: "1050.00 UAH",
    availability: "in_stock",
    brand: "Gramm",
    productType: "Аксесуари > Щипці"
  });
});

test("id, price and availability match the product page structured data", () => {
  for (const overrides of [
    { price: 1050, discount: 15, numberOf: 0 },
    { price: "999", discount: null, numberOf: "2" },
    { price: 777, discount: 33, numberOf: 1 }
  ]) {
    const source = product(overrides);
    const item = toMerchantFeedItem(source);
    const jsonLd = buildProductJsonLd({
      product: source,
      locale: "uk",
      name: source.name,
      description: "",
      url: item.link
    });
    assert.equal(item.id, jsonLd.sku);
    assert.equal(
      item.salePrice ?? item.price,
      `${jsonLd.offers.price.toFixed(2)} UAH`
    );
    assert.equal(
      item.availability === "in_stock",
      jsonLd.offers.availability === "https://schema.org/InStock"
    );
  }
});

test("a discount keeps the old price and adds the sale price", () => {
  const item = toMerchantFeedItem(product({ price: 1050, discount: 15 }));
  assert.equal(item.price, "1050.00 UAH");
  assert.equal(item.salePrice, "892.00 UAH");
  assert.equal(toMerchantFeedItem(product()).salePrice, undefined);
});

test("only the listed accessory types reach the feed", () => {
  for (const slug of Object.keys(MERCHANT_FEED_TYPES)) {
    if (MERCHANT_FEED_TYPES[slug].slugPrefixes) continue;
    assert.ok(toMerchantFeedItem(ofType(slug)), slug);
  }
  for (const slug of [
    "chasha",
    "kalaudi",
    "vydelky-dlia-tiutiunu",
    "some-new-type"
  ]) {
    assert.equal(toMerchantFeedItem(ofType(slug)), undefined, slug);
  }
  for (const category of ["hookah", "tobacco", "coal", "bong"]) {
    assert.equal(
      toMerchantFeedItem(
        product({ category: { data: { attributes: { name: category } } } })
      ),
      undefined,
      category
    );
  }
});

test("other accessories are limited to springs, hose holders and mats", () => {
  const other = "inshi-aksesuary-dlia-kalianu";
  for (const id of [
    "957-pruzhina-dlya-shlanga-kalyanu-hornet",
    "1288-trymach-hornet-plastic-dlia-shlanha",
    "1290-kylymok-lavart-dlia-sushinnia-chash",
    "2345-kilimok-dlya-kalyanu-fumari-30-30-sm"
  ]) {
    assert.equal(
      toMerchantFeedItem(ofType(other, id))?.productType,
      "Аксесуари > Інші аксесуари",
      id
    );
  }
  for (const id of [
    "1578-folga-dlya-kalyanu-al-fakher-z-otvorami-50-listiv",
    "1286-nabir-unltd-dlia-ukladannia-tiutiunu",
    "1287-doshka-gramm-workboard",
    "2335-melasoulovlyuvach-storm-gold",
    "2316-filtr-shahti-hornet-molasses-catcher-v3-0-chervonij",
    "2329-difuzor-dlya-kalyanu-embery-mini-mono-2-0-bilij",
    "1289-kiltse-embery-dlia-fruktovoi-chashi",
    "1285-probka-gramm-bowl-bung",
    "3000-folga-z-trymachem-pruzhina"
  ]) {
    assert.equal(toMerchantFeedItem(ofType(other, id)), undefined, id);
  }
});

test("tobacco and nicotine mentions keep a product out", () => {
  for (const overrides of [
    { name: "Колба для ТЮТЮНУ" },
    { descriptionMarkdown: "Підходить для будь-якого табака" },
    { descriptions: "Без nicotine" },
    { descriptionMarkdown: "", descriptions: "Нікотин" },
    { name: "Tobacco bowl" },
    { descriptionMarkdown: "Табачна суміш" },
    { descriptions: "nicotin-free" },
    { compositeId: "1579-shhiptsi-dlia-tiutiunu" }
  ]) {
    assert.equal(toMerchantFeedItem(product(overrides)), undefined);
  }
});

test("descriptions are plain text, fall back to the name and stay under 5000 chars", () => {
  assert.equal(
    toMerchantFeedItem(
      product({
        descriptionMarkdown: "",
        descriptions: "Рядок 1\n\nРядок <b>2</b>"
      })
    ).description,
    "Рядок 1 Рядок 2"
  );
  assert.equal(
    toMerchantFeedItem(product({ descriptionMarkdown: null })).description,
    "Щипці Gramm"
  );
  const long = toMerchantFeedItem(
    product({ descriptionMarkdown: "щ".repeat(6000) })
  ).description;
  assert.equal(long.length, 5000);
});

test("unbranded products have no brand and at most ten extra images", () => {
  const item = toMerchantFeedItem(
    product({
      brand: {
        data: { attributes: { name: "Hookah Store", slug: "hookah-store" } }
      },
      gallery: {
        data: Array.from({ length: 14 }, (_, index) => ({
          attributes: { url: `${S3}/${index}.webp` }
        }))
      }
    })
  );
  assert.equal(item.brand, undefined);
  assert.equal(item.additionalImageLinks.length, 10);
});

test("products without an image, a price or an id are skipped", () => {
  assert.equal(toMerchantFeedItem(product({ discount: 100 })), undefined);
  assert.equal(toMerchantFeedItem(product({ previewImage: null })), undefined);
  assert.equal(toMerchantFeedItem(product({ price: 0 })), undefined);
  assert.equal(
    toMerchantFeedItem(product({ compositeId: "shhiptsi-gramm" })),
    undefined
  );
});

test("duplicate ids are listed once", () => {
  assert.equal(buildMerchantFeedItems([product(), product()]).length, 1);
});

test("the feed is RSS 2.0 with escaped values", () => {
  assert.equal(
    escapeXml(`a & <b> "c" 'd'\u0001`),
    "a &amp; &lt;b&gt; &quot;c&quot; &apos;d&apos;"
  );
  const xml = renderMerchantFeed(
    buildMerchantFeedItems([
      product({ name: `Щипці "Big" & <Small>`, discount: 10 })
    ])
  );
  assert.match(
    xml,
    /^<\?xml version="1.0" encoding="UTF-8"\?>\n<rss version="2.0" xmlns:g="http:\/\/base.google.com\/ns\/1.0">/
  );
  assert.match(
    xml,
    /<g:title>Щипці &quot;Big&quot; &amp; &lt;Small&gt;<\/g:title>/
  );
  assert.match(
    xml,
    /<g:price>1050.00 UAH<\/g:price>\n\s+<g:sale_price>945.00 UAH<\/g:sale_price>/
  );
  assert.match(xml, /<g:condition>new<\/g:condition>/);
  assert.match(xml, /<g:identifier_exists>no<\/g:identifier_exists>/);
  assert.doesNotMatch(xml, /& /);
});

test("the Strapi query asks only for allowed Ukrainian accessories, page by page", () => {
  const query = print(GET_MERCHANT_FEED_PRODUCTS_QUERY);
  assert.match(query, /locale: "uk"/);
  assert.match(query, /category: \{name: \{eq: "accessory"\}\}/);
  assert.match(query, /slugType: \{in: \$types\}/);
  assert.match(query, /pagination: \{page: \$page, pageSize: 250\}/);
});
