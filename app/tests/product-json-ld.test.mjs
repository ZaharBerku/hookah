import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
  locale: "uk",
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

test("the offer uses the effective price shown on the product page", () => {
  for (const [discount, expected] of [
    ["9", 637],
    [undefined, 700],
    [null, 700],
    ["0", 700]
  ]) {
    const { offers } = build({ product: { ...product, price: 700, discount } });
    assert.equal(offers.price, expected);
  }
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

test("the rendered offer publishes the 14-day return policy and leaves shipping to the store", (t) => {
  const saved = process.env.NEXT_PUBLIC_BASE_URL;
  process.env.NEXT_PUBLIC_BASE_URL = "https://seo.example";
  t.after(() => {
    if (saved === undefined) delete process.env.NEXT_PUBLIC_BASE_URL;
    else process.env.NEXT_PUBLIC_BASE_URL = saved;
  });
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
    applicableCountry: "UA",
    returnPolicyCategory: "https://schema.org/MerchantReturnFiniteReturnWindow",
    merchantReturnDays: 14,
    returnMethod: "https://schema.org/ReturnByMail",
    returnFees: "https://schema.org/ReturnFeesCustomerResponsibility",
    merchantReturnLink: "https://seo.example/uk/returns",
    returnPolicyCountry: "UA"
  });
  assert.equal("shippingDetails" in offers, false);
  assert.equal("deliveryTime" in offers, false);
  assert.equal("validFrom" in offers, false);
});

test("the return policy links the returns page of the page locale without a base URL", () => {
  const saved = process.env.NEXT_PUBLIC_BASE_URL;
  delete process.env.NEXT_PUBLIC_BASE_URL;
  try {
    for (const locale of ["uk", "ru"]) {
      const { offers } = build({
        locale,
        url: `https://hookahstore.com.ua/${locale}/hookah/x/1-x`
      });
      assert.equal(
        offers.hasMerchantReturnPolicy.merchantReturnLink,
        `https://hookahstore.com.ua/${locale}/returns`
      );
    }
  } finally {
    if (saved !== undefined) process.env.NEXT_PUBLIC_BASE_URL = saved;
  }
});

test("non-returnable products publish a no-returns policy without a window", () => {
  const { offers } = build({ returnable: false });
  assert.deepEqual(offers.hasMerchantReturnPolicy, {
    "@type": "MerchantReturnPolicy",
    applicableCountry: "UA",
    returnPolicyCategory: "https://schema.org/MerchantReturnNotPermitted"
  });
});

const renderAccessoryJsonLd = async (type) => {
  const locale = "uk";
  const messages = JSON.parse(
    readFileSync(resolve(src, "../messages", `${locale}.json`), "utf8")
  );
  const { createTranslator } = appRequire("next-intl");
  const relation = (attributes) => ({ data: { attributes } });
  const page = createLoader({
    "next-intl/server": {
      getMessages: async () => messages,
      getTranslations: async ({ namespace }) =>
        createTranslator({ locale, messages, namespace }),
      unstable_setRequestLocale: () => {}
    },
    "@/componets/molecules/Head": { Head: () => null },
    "@/componets/molecules/Breadcrumb": { Breadcrumb: () => null },
    "@/componets/organisms/CompanionProducts": {
      CompanionProducts: () => null
    },
    "@/componets/organisms/CompatibleParts": { CompatibleParts: () => null },
    "@/componets/pages/AccessoryProductPage": {
      AccessoryProductPage: () => null
    },
    "@/lib/compatibleParts": { loadCompatibleParts: async () => [] },
    "@/lib/server": {
      getCachedQuery: async () => ({
        data: {
          products: {
            data: [
              {
                id: "1",
                attributes: {
                  name: "Test Accessory",
                  compositeId: "7-test-accessory",
                  price: 300,
                  numberOf: 2,
                  category: relation({ name: "accessory" }),
                  type: relation({ slugType: type }),
                  brand: relation({ name: "Test Brand", slug: "test-brand" })
                }
              }
            ]
          }
        }
      }),
      productReadSettings: () => ({})
    }
  })(
    resolve(src, "app/[locale]/accessory/[type]/[brand]/[accessoryId]/page.tsx")
  );
  const tree = await page.default({
    params: {
      locale,
      type,
      brand: "test-brand",
      accessoryId: "7-test-accessory"
    }
  });
  return [tree.props.children]
    .flat()
    .find((child) => child?.props?.structuredData).props.structuredData;
};

test("personal mouthpiece pages mark their products as non-returnable", async () => {
  const mouthpiece = await renderAccessoryJsonLd("personalni-mundshtuki");
  assert.equal(
    mouthpiece.offers.hasMerchantReturnPolicy.returnPolicyCategory,
    "https://schema.org/MerchantReturnNotPermitted"
  );
  assert.equal(
    "merchantReturnDays" in mouthpiece.offers.hasMerchantReturnPolicy,
    false
  );

  const bowl = await renderAccessoryJsonLd("chasha");
  assert.equal(
    bowl.offers.hasMerchantReturnPolicy.returnPolicyCategory,
    "https://schema.org/MerchantReturnFiniteReturnWindow"
  );
  assert.equal(bowl.offers.hasMerchantReturnPolicy.merchantReturnDays, 14);
});
