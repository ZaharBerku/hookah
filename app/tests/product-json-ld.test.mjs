import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const load = createLoader({});
const product = {
  compositeId: "650-shahta-kalyanu-karma-3-0-walnut",
  numberOf: 3,
  price: 2100,
  details: [{ key: "Material", value: "Steel" }]
};
const input = {
  product,
  name: "Test Product",
  description: "Steel product.",
  image: "https://images.example/product.png",
  brandName: "Test Brand",
  url: "https://hookahstore.com.ua/uk/hookah/karma/650-shahta-kalyanu-karma-3-0-walnut"
};

const build = (overrides = {}) =>
  load(resolve(src, "utils/seo/productJsonLd.ts")).buildProductJsonLd({
    ...input,
    ...overrides
  });

test("the product and offer preserve product data with a numeric ID as text SKU", () => {
  const jsonLd = build();
  assert.equal(jsonLd["@context"], "https://schema.org");
  assert.equal(jsonLd["@type"], "Product");
  assert.equal(jsonLd.name, input.name);
  assert.equal(jsonLd.description, input.description);
  assert.equal(jsonLd.image, input.image);
  assert.deepEqual(jsonLd.brand, { "@type": "Brand", name: input.brandName });
  assert.equal(jsonLd.sku, "650");
  assert.equal(jsonLd.offers["@type"], "Offer");
  assert.equal(jsonLd.offers.price, 2100);
  assert.equal(jsonLd.offers.priceCurrency, "UAH");
  assert.equal(jsonLd.offers.url, input.url);
  assert.deepEqual(jsonLd.additionalProperty, [
    { "@type": "PropertyValue", name: "Material", value: "Steel" }
  ]);
  assert.equal("weight" in jsonLd, false);
  assert.equal(build({ weight: 50 }).weight.value, 50);
  assert.equal(build({ weight: 50 }).weight.unitCode, "GRM");
});

test("an unparseable SKU is omitted instead of publishing a slug or fake ID", () => {
  const jsonLd = build({ product: { ...product, compositeId: "legacy-id" } });
  assert.equal("sku" in JSON.parse(JSON.stringify(jsonLd)), false);
});

test("stock status uses positive quantity, without claiming a purchase limit", () => {
  for (const [numberOf, availability] of [
    [3, "InStock"],
    ["1", "InStock"],
    [0, "OutOfStock"],
    [-2, "OutOfStock"],
    [undefined, "OutOfStock"]
  ]) {
    const { offers } = build({ product: { ...product, numberOf } });
    assert.equal(offers.availability, `https://schema.org/${availability}`);
    assert.equal("eligibleQuantity" in offers, false);
  }
});

test("the rendered offer describes only known return and shipping terms", () => {
  const React = appRequire("react");
  const { renderToStaticMarkup } = appRequire("react-dom/server");
  const { Head } = load(resolve(src, "componets/molecules/Head/index.tsx"));
  const html = renderToStaticMarkup(
    React.createElement(Head, { structuredData: build() })
  );
  const [, json] = html.match(
    /<script type="application\/ld\+json">([\s\S]*?)<\/script>/
  );
  const { offers } = JSON.parse(json);
  assert.deepEqual(offers.hasMerchantReturnPolicy, {
    "@type": "MerchantReturnPolicy",
    returnPolicyCategory: "https://schema.org/MerchantReturnNotPermitted",
    applicableCountry: "UA"
  });
  assert.deepEqual(offers.shippingDetails, {
    "@type": "OfferShippingDetails",
    shippingDestination: {
      "@type": "DefinedRegion",
      addressCountry: "UA"
    },
    deliveryTime: {
      "@type": "ShippingDeliveryTime",
      handlingTime: {
        "@type": "QuantitativeValue",
        minValue: 1,
        maxValue: 2,
        unitCode: "DAY"
      }
    }
  });
  assert.equal("deliveryTime" in offers, false);
  assert.equal("validFrom" in offers, false);
});
