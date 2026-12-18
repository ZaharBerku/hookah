import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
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

test("items filed under the store's own brand carry no brand", () => {
  assert.equal("brand" in build({ brandSlug: "hookah-store" }), false);
  assert.deepEqual(build({ brandSlug: "karma" }).brand, {
    "@type": "Brand",
    name: input.brandName
  });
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

test("the rendered offer publishes the 14-day return policy and shipping times", (t) => {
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
  const days = (minValue, maxValue) => ({
    "@type": "QuantitativeValue",
    minValue,
    maxValue,
    unitCode: "DAY"
  });
  assert.deepEqual(offers.shippingDetails, {
    "@type": "OfferShippingDetails",
    shippingDestination: { "@type": "DefinedRegion", addressCountry: "UA" },
    deliveryTime: {
      "@type": "ShippingDeliveryTime",
      businessDays: {
        "@type": "OpeningHoursSpecification",
        dayOfWeek: [
          "https://schema.org/Monday",
          "https://schema.org/Tuesday",
          "https://schema.org/Wednesday",
          "https://schema.org/Thursday",
          "https://schema.org/Friday"
        ]
      },
      handlingTime: days(1, 2),
      transitTime: days(1, 3)
    }
  });
  assert.equal("shippingRate" in offers.shippingDetails, false);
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
    "@/componets/organisms/JointFit": {
      JointFit: () => null,
      JointFitNote: () => null
    },
    "@/lib/jointFit": { loadJointSource: async () => null },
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
      cachedQuery: async () => ({
        data: { productReviews: { total: 0, average: null, reviews: [] } }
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

test("offer shipping times match the store shipping service", () => {
  const { shippingServiceJsonLd } = load(
    resolve(src, "utils/seo/storePolicies.ts")
  );
  const store = shippingServiceJsonLd();
  for (const returnable of [true, false]) {
    const { shippingDetails } = build({ returnable }).offers;
    const { deliveryTime } = shippingDetails;
    assert.deepEqual(deliveryTime.handlingTime, store.handlingTime.duration);
    assert.deepEqual(
      deliveryTime.transitTime,
      store.shippingConditions.transitTime.duration
    );
    assert.deepEqual(
      deliveryTime.businessDays.dayOfWeek,
      store.handlingTime.businessDays
    );
    assert.deepEqual(
      shippingDetails.shippingDestination,
      store.shippingConditions.shippingDestination
    );
  }
});

test("product Open Graph tags declare a product with the offer price", () => {
  const React = appRequire("react");
  const { renderToStaticMarkup } = appRequire("react-dom/server");
  const { Head } = load(resolve(src, "componets/molecules/Head/index.tsx"));
  const { offers } = build({
    product: { ...product, price: 700, discount: 9 }
  });
  const html = renderToStaticMarkup(
    React.createElement(Head, { productOffer: offers })
  );
  assert.equal(
    html,
    '<meta property="og:type" content="product"/>' +
      '<meta property="product:price:amount" content="637"/>' +
      '<meta property="product:price:currency" content="UAH"/>'
  );
  assert.doesNotMatch(
    renderToStaticMarkup(React.createElement(Head, { structuredData: {} })),
    /og:type/
  );
});

const productPages = () => {
  const pages = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name === "page.tsx" && /\[\w+Id\]$/.test(dir))
        pages.push(path);
    }
  };
  walk(resolve(src, "app/[locale]"));
  return pages;
};

test("every product page renders product Open Graph and leaves og:type out of metadata", () => {
  const pages = productPages();
  assert.equal(pages.length, 6);
  for (const page of pages) {
    const source = readFileSync(page, "utf8");
    assert.match(
      source,
      /<Head structuredData=\{jsonLd\} productOffer=\{jsonLd\.offers\} \/>/,
      page
    );
    const metadata = source.slice(source.indexOf("generateMetadata"));
    assert.doesNotMatch(metadata, /\btype: "(website|article)"/, page);
  }
});

test("every product page passes its brand slug to the product JSON-LD", () => {
  for (const page of productPages()) {
    const source = readFileSync(page, "utf8");
    const start = source.indexOf("buildProductJsonLd({");
    const call = source.slice(start, source.indexOf("\n  });", start));
    assert.match(call, /\bbrandSlug: /, page);
  }
});

const reviewOf = (overrides = {}) => ({
  id: "1",
  rating: 5,
  text: "Great hookah",
  firstName: "Іван",
  lastName: "Петренко",
  createdAt: "2026-12-20T10:00:00.000Z",
  ...overrides
});

test("a reviewed product carries its rating and the reviews on the page", () => {
  const jsonLd = build({
    reviews: {
      total: 2,
      average: 4.5,
      reviews: [
        reviewOf(),
        reviewOf({
          id: "2",
          rating: 4,
          text: "Good",
          firstName: "Олена",
          lastName: "Коваль",
          createdAt: "2026-12-19T09:00:00.000Z"
        })
      ]
    }
  });
  assert.deepEqual(jsonLd.aggregateRating, {
    "@type": "AggregateRating",
    ratingValue: 4.5,
    reviewCount: 2,
    bestRating: 5,
    worstRating: 1
  });
  assert.deepEqual(jsonLd.review, [
    {
      "@type": "Review",
      author: { "@type": "Person", name: "Іван Петренко" },
      datePublished: "2026-12-20",
      reviewRating: {
        "@type": "Rating",
        ratingValue: 5,
        bestRating: 5,
        worstRating: 1
      },
      reviewBody: "Great hookah"
    },
    {
      "@type": "Review",
      author: { "@type": "Person", name: "Олена Коваль" },
      datePublished: "2026-12-19",
      reviewRating: {
        "@type": "Rating",
        ratingValue: 4,
        bestRating: 5,
        worstRating: 1
      },
      reviewBody: "Good"
    }
  ]);
});

test("the review count is the product total, not the reviews on the page", () => {
  const jsonLd = build({
    reviews: { total: 12, average: 4.8, reviews: [reviewOf()] }
  });
  assert.equal(jsonLd.aggregateRating.reviewCount, 12);
  assert.equal(jsonLd.review.length, 1);
});

test("a product without reviews has no rating markup", () => {
  const empty = [
    undefined,
    null,
    { total: 0, average: null, reviews: [] },
    { total: 2, average: 4.5, reviews: [] },
    { total: 1, average: null, reviews: [reviewOf()] }
  ];
  for (const reviews of empty) {
    const jsonLd = build({ reviews });
    assert.equal("aggregateRating" in jsonLd, false);
    assert.equal("review" in jsonLd, false);
  }
  assert.equal(
    JSON.stringify(build({ reviews: null })),
    JSON.stringify(build())
  );
});

test("a review without text has no body", () => {
  for (const text of [null, "", "   "]) {
    const jsonLd = build({
      reviews: { total: 1, average: 5, reviews: [reviewOf({ text })] }
    });
    assert.equal("reviewBody" in jsonLd.review[0], false);
  }
});

test("a review is dated by the calendar day in Kyiv", () => {
  const dated = (createdAt) =>
    build({
      reviews: { total: 1, average: 5, reviews: [reviewOf({ createdAt })] }
    }).review[0].datePublished;
  assert.equal(dated("2026-12-20T22:30:00.000Z"), "2026-12-21");
  assert.equal(dated("2026-12-20T21:59:59.000Z"), "2026-12-20");
  assert.equal(dated("2026-07-20T21:30:00.000Z"), "2026-07-21");
  assert.equal(dated("2026-07-20T20:59:59.000Z"), "2026-07-20");
});

test("markup never carries a phone", () => {
  const withPhone = reviewOf({ phone: "+380501234567" });
  const text = JSON.stringify(
    build({ reviews: { total: 1, average: 5, reviews: [withPhone] } })
  );
  assert.doesNotMatch(text, /phone|380501234567/i);
});

test("review text cannot close the script tag", () => {
  const { serializeJsonLd } = load(resolve(src, "utils/seo/jsonLd.tsx"));
  const jsonLd = build({
    reviews: {
      total: 1,
      average: 5,
      reviews: [reviewOf({ text: "</script><b>x</b>" })]
    }
  });
  assert.doesNotMatch(serializeJsonLd(jsonLd), /<\/script/i);
});
