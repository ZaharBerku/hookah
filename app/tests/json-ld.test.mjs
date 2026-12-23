import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");

const load = createLoader({});
const { JsonLd, serializeJsonLd, homeJsonLd } = load(
  resolve(src, "utils/seo/jsonLd.tsx")
);
const { Head } = load(resolve(src, "componets/molecules/Head/index.tsx"));
const { merchantReturnPolicyJsonLd, shippingServiceJsonLd } = load(
  resolve(src, "utils/seo/storePolicies.ts")
);

const scripts = (html) =>
  [
    ...html.matchAll(
      /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g
    )
  ].map((match) => JSON.parse(match[1]));

test("serialised structured data cannot end its script tag", () => {
  const text = serializeJsonLd({ a: "</script><!-- x", b: "&" });
  assert.doesNotMatch(text, /</);
  assert.deepEqual(JSON.parse(text), { a: "</script><!-- x", b: "&" });
});

test("structured data is rendered as server script tags", () => {
  const faq = { "@type": "FAQPage", name: "faq" };
  const markup = renderToStaticMarkup(
    React.createElement(Head, {
      structuredData: faq
    })
  );
  assert.deepEqual(scripts(markup), [faq]);
  assert.equal(
    renderToStaticMarkup(
      React.createElement(Head, { structuredData: undefined })
    ),
    ""
  );
  assert.equal(
    renderToStaticMarkup(React.createElement(JsonLd, { data: null })),
    ""
  );
});

const homeSource = readFileSync(resolve(src, "app/[locale]/page.tsx"), "utf8");
const layoutSource = readFileSync(
  resolve(src, "app/[locale]/layout.tsx"),
  "utf8"
);

test("the home page builds the online store and the website", () => {
  const [organization, website] = homeJsonLd({
    locale: "uk",
    description: "Опис"
  });
  assert.deepEqual(organization, {
    "@context": "https://schema.org",
    "@type": "OnlineStore",
    "@id": "https://hookahstore.com.ua/#store",
    name: "Hookah Store",
    description: "Опис",
    url: "https://hookahstore.com.ua/uk",
    logo: "https://strapi-hookah-images.s3.us-east-1.amazonaws.com/logo_b8a1bc1da6.png",
    telephone: "+380636165809",
    email: "hookahstore.com.ua@gmail.com",
    areaServed: "UA",
    sameAs: ["https://www.instagram.com/hookahstore.ua/"],
    contactPoint: {
      "@type": "ContactPoint",
      telephone: "+380636165809",
      email: "hookahstore.com.ua@gmail.com",
      contactType: "customer service",
      areaServed: "UA"
    },
    hasMerchantReturnPolicy: merchantReturnPolicyJsonLd("uk"),
    hasShippingService: shippingServiceJsonLd()
  });
  assert.deepEqual(organization.hasMerchantReturnPolicy, {
    "@type": "MerchantReturnPolicy",
    applicableCountry: "UA",
    returnPolicyCategory: "https://schema.org/MerchantReturnFiniteReturnWindow",
    merchantReturnDays: 14,
    returnMethod: "https://schema.org/ReturnByMail",
    returnFees: "https://schema.org/ReturnFeesCustomerResponsibility",
    merchantReturnLink: "https://hookahstore.com.ua/uk/returns",
    returnPolicyCountry: "UA",
    customerRemorseReturnFees:
      "https://schema.org/ReturnFeesCustomerResponsibility",
    itemDefectReturnFees: "https://schema.org/FreeReturn",
    itemCondition: "https://schema.org/NewCondition"
  });
  assert.equal(organization.hasMerchantReturnPolicy.merchantReturnDays, 14);
  assert.match(
    organization.hasMerchantReturnPolicy.merchantReturnLink,
    /\/uk\/returns$/
  );
  assert.equal("address" in organization, false);
  assert.deepEqual(organization.hasShippingService, {
    "@type": "ShippingService",
    handlingTime: {
      "@type": "ServicePeriod",
      businessDays: [
        "https://schema.org/Monday",
        "https://schema.org/Tuesday",
        "https://schema.org/Wednesday",
        "https://schema.org/Thursday",
        "https://schema.org/Friday"
      ],
      duration: {
        "@type": "QuantitativeValue",
        minValue: 1,
        maxValue: 2,
        unitCode: "DAY"
      }
    },
    shippingConditions: {
      "@type": "ShippingConditions",
      shippingDestination: { "@type": "DefinedRegion", addressCountry: "UA" },
      transitTime: {
        "@type": "ServicePeriod",
        duration: {
          "@type": "QuantitativeValue",
          minValue: 1,
          maxValue: 3,
          unitCode: "DAY"
        }
      }
    }
  });
  assert.equal(
    "shippingRate" in organization.hasShippingService.shippingConditions,
    false
  );
  assert.match(
    homeJsonLd({ locale: "ru", description: "d" })[0].hasMerchantReturnPolicy
      .merchantReturnLink,
    /\/ru\/returns$/
  );
  assert.deepEqual(website, {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: "Hookah Store",
    url: "https://hookahstore.com.ua/uk",
    inLanguage: "uk"
  });
  assert.equal(
    homeJsonLd({ locale: "ru", description: "d" })[1].url,
    "https://hookahstore.com.ua/ru"
  );
  assert.doesNotMatch(layoutSource, /JsonLd/);
  assert.match(homeSource, /homeJsonLd\(/);
  assert.doesNotMatch(homeSource, /"@type": "(Organization|OnlineStore)"/);
});
