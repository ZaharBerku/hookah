import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");

const load = createLoader({});
const { JsonLd, serializeJsonLd, siteJsonLd } = load(
  resolve(src, "utils/seo/jsonLd.tsx")
);
const { Head } = load(resolve(src, "componets/molecules/Head/index.tsx"));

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
  const crumbs = { "@type": "BreadcrumbList", name: "crumbs" };
  const both = renderToStaticMarkup(
    React.createElement(Head, {
      structuredData: faq,
      breadcrumbsJsonLd: crumbs
    })
  );
  assert.deepEqual(scripts(both), [faq, crumbs]);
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

test("every page carries the organisation and the website", () => {
  const [organization, website] = siteJsonLd({
    locale: "uk",
    name: "Магазин Кальянів",
    description: "Опис"
  });
  assert.deepEqual(organization, {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: "Магазин Кальянів",
    description: "Опис",
    url: "https://hookahstore.com.ua/uk",
    logo: "https://strapi-hookah-images.s3.us-east-1.amazonaws.com/logo_b8a1bc1da6.png",
    sameAs: [
      "https://www.instagram.com/hookahstore.ua/?igsh=MW5yNTFjM29hang4dw%3D%3D"
    ],
    contactPoint: {
      "@type": "ContactPoint",
      telephone: "+38 (063) 616-5809",
      contactType: "customer service",
      areaServed: "UA"
    }
  });
  assert.deepEqual(website, {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: "Hookah Store",
    url: "https://hookahstore.com.ua/uk",
    inLanguage: "uk"
  });
  assert.equal(
    siteJsonLd({ locale: "ru", name: "n", description: "d" })[1].url,
    "https://hookahstore.com.ua/ru"
  );
  assert.match(layoutSource, /siteJsonLd\(/);
  assert.doesNotMatch(homeSource, /"@type": "Organization"/);
});
