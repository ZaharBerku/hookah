import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const load = createLoader({
  "@/utils/seo/sitemapLastmod": {
    listingEntry: (_index, _locale, path) => path
  }
});
const { parseFaqText } = load(resolve(src, "utils/faqText.ts"));
const { isRemovedCatalogPath } = load(resolve(src, "lib/removedCatalog.ts"));
const sitemapBrands = new Set(
  load(resolve(src, "app/sitemapBrands.ts")).default(new Map())
);

const messages = Object.fromEntries(
  ["uk", "ru"].map((locale) => [
    locale,
    JSON.parse(
      readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
    )
  ])
);

const BLOG_SLUGS = new Set([
  "budova-kalianu",
  "personalnyi-mundshtuk",
  "shcho-take-kalaud",
  "yak-pochystyty-kalian",
  "yak-rozpalyty-vuhillia",
  "yak-vybraty-kalian",
  "yak-zibraty-kalian",
  "yake-vuhillia-vybraty",
  "yaku-chashu-vybraty"
]);
const STATIC_PAGES = new Set([
  "",
  "about",
  "blog",
  "contacts",
  "delivery-payment",
  "returns",
  "hookah",
  "tobacco",
  "coal",
  "accessory"
]);

// Live brand pages whose listing has no FAQ texts of its own.
const TEXTLESS_TYPE_BRANDS = new Set([
  "accessory/kolbi/2x2-hookah",
  "accessory/chasha/2x2-hookah"
]);
const COAL_BRAND_TYPES = {
  coaleco: "kokosove",
  escobar: "kokosove",
  garden: "kokosove",
  gorilla: "kokosove",
  gresco: "gorihove",
  ignis: "kokosove",
  phoenix: "kokosove",
  "tom-coco-gold": "kokosove",
  unity: "kokosove",
  yahya: "kokosove"
};

const hasFaq = (node) => Array.isArray(node?.faq) && node.faq.length > 0;

const isLiveListing = (m, segments) => {
  const [category, type, brand, ...rest] = segments;
  if (rest.length) return false;
  if (
    segments.length === 2 &&
    (category === "hookah" || category === "tobacco")
  )
    return (
      sitemapBrands.has(`${category}/${type}`) &&
      hasFaq(m[category === "hookah" ? "Hookah" : "Tobacco"].Brands?.[type])
    );
  if (category === "coal") {
    const typeEntry = m.Coal.Types?.[type];
    if (typeof typeEntry?.title !== "string") return false;
    return (
      brand === undefined ||
      (hasFaq(m.Coal.Brands?.[brand]) && COAL_BRAND_TYPES[brand] === type)
    );
  }
  if (category === "accessory") {
    const typeEntry = m.Accessory.Types?.[type];
    if (typeof typeEntry?.title !== "string") return false;
    return (
      brand === undefined ||
      hasFaq(typeEntry.Brands?.[brand]) ||
      TEXTLESS_TYPE_BRANDS.has(segments.join("/"))
    );
  }
  return false;
};

const isLiveRoute = (m, path) => {
  if (isRemovedCatalogPath(path)) return false;
  const [, , ...segments] = path.split("/");
  if (segments.length <= 1) return STATIC_PAGES.has(segments[0] ?? "");
  if (segments[0] === "blog")
    return segments.length === 2 && BLOG_SLUGS.has(segments[1]);
  return isLiveListing(m, segments);
};

const listingPages = (m) => {
  const pages = [];
  const add = (key, node, own) =>
    hasFaq(node) && pages.push({ key, node, own });
  const brands = (prefix, entries, base) => {
    for (const [slug, node] of Object.entries(entries ?? {}))
      add(`${prefix}.${slug}`, node, base && `${base}/${slug}`);
  };
  for (const [ns, base] of [
    ["Hookah", "/hookah"],
    ["Tobacco", "/tobacco"]
  ]) {
    add(`${ns}.Main`, m[ns].Main, base);
    brands(`${ns}.Brands`, m[ns].Brands, base);
  }
  add("Coal.Main", m.Coal.Main, "/coal");
  brands("Coal.Types", m.Coal.Types, "/coal");
  brands("Coal.Brands", m.Coal.Brands, null);
  add("Accessory.Main", m.Accessory.Main, "/accessory");
  for (const [type, node] of Object.entries(m.Accessory.Types)) {
    add(`Accessory.Types.${type}`, node, `/accessory/${type}`);
    brands(`Accessory.Types.${type}.Brands`, node.Brands, `/accessory/${type}`);
  }
  return pages;
};

const faqLinks = (node, locale) =>
  node.faq.flatMap(({ title, subtitle }) => {
    assert.doesNotMatch(title, /\]\(/, `link markup in FAQ title "${title}"`);
    return parseFaqText(subtitle, locale).flat();
  });

for (const locale of ["uk", "ru"]) {
  const m = messages[locale];

  test(`${locale} FAQ links point to live listing, blog or info pages`, () => {
    for (const { key, node } of listingPages(m)) {
      for (const part of faqLinks(node, locale)) {
        if (typeof part === "string") {
          assert.doesNotMatch(
            part,
            /\]\(/,
            `${key}: unparsed link in "${part}"`
          );
          continue;
        }
        assert.match(
          part.href,
          new RegExp(`^/${locale}(/|$)`),
          `${key}: ${part.href} must use the ${locale} locale`
        );
        assert.ok(
          isLiveRoute(m, part.href),
          `${key}: ${part.href} is not live`
        );
      }
    }
  });

  test(`${locale} listing FAQs carry 2–5 distinct internal links`, () => {
    const pages = listingPages(m);
    assert.ok(pages.length > 100);
    for (const { key, node, own } of pages) {
      const hrefs = faqLinks(node, locale)
        .filter((part) => typeof part !== "string")
        .map((part) => part.href);
      assert.ok(
        hrefs.length >= 2 && hrefs.length <= 5,
        `${key} has ${hrefs.length} links`
      );
      assert.equal(new Set(hrefs).size, hrefs.length, `${key} repeats a link`);
      if (own) {
        assert.ok(
          !hrefs.includes(`/${locale}${own}`),
          `${key} links to itself`
        );
      }
    }
  });
}

for (const locale of ["uk", "ru"]) {
  test(`${locale} home FAQ links the catalog sections and delivery`, () => {
    const m = messages[locale];
    const hrefs = faqLinks(m.Home.Main, locale)
      .filter((part) => typeof part !== "string")
      .map((part) => part.href);
    assert.ok(hrefs.length >= 5 && hrefs.length <= 10, `${hrefs.length} links`);
    assert.equal(new Set(hrefs).size, hrefs.length);
    for (const href of hrefs) {
      assert.match(href, new RegExp(`^/${locale}/`));
      assert.ok(isLiveRoute(m, href), `${href} is not live`);
    }
    assert.ok(hrefs.includes(`/${locale}/delivery-payment`));
  });

  test(`${locale} main category FAQs link the delivery page`, () => {
    for (const ns of ["Hookah", "Coal", "Accessory"]) {
      const hrefs = faqLinks(messages[locale][ns].Main, locale)
        .filter((part) => typeof part !== "string")
        .map((part) => part.href);
      assert.ok(hrefs.includes(`/${locale}/delivery-payment`), ns);
    }
  });
}

test("every coal brand with texts has a known type", () => {
  for (const [brand, node] of Object.entries(messages.uk.Coal.Brands)) {
    if (hasFaq(node)) assert.ok(COAL_BRAND_TYPES[brand], brand);
  }
});

test("FAQ link guard rejects removed and unknown routes", () => {
  const m = messages.uk;
  for (const path of [
    "/uk/tobacco/white-smok",
    "/uk/hookah/unknown-brand",
    "/uk/accessory/kolbi/unknown-brand",
    "/uk/coal/unknown-type",
    "/uk/coal/gorihove/yahya",
    "/uk/blog/unknown-article",
    "/uk/hookah/yahya/extra"
  ]) {
    assert.equal(isLiveRoute(m, path), false, path);
  }
  for (const path of [
    "/uk",
    "/uk/delivery-payment",
    "/uk/hookah/gramm",
    "/uk/tobacco/swipe",
    "/uk/coal/kokosove/ignis",
    "/uk/accessory/chasha/lavart",
    "/uk/blog/shcho-take-kalaud"
  ]) {
    assert.equal(isLiveRoute(m, path), true, path);
  }
});
