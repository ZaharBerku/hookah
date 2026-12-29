import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { adviseDetails, adviseUnless } from "./support/advisories.mjs";
import { AGE_LINE } from "./support/age-line.mjs";
import { faqLinksAdvice, linkDensityAdvice } from "./support/link-norm.mjs";
import {
  COAL_BRAND_TYPES,
  hasFaq,
  isLiveRoute
} from "./support/live-routes.mjs";
import { createLoader, src } from "./support/load-tsx.mjs";

const { parseFaqText } = createLoader({})(resolve(src, "utils/faqText.ts"));

const messages = Object.fromEntries(
  ["uk", "ru"].map((locale) => [
    locale,
    JSON.parse(
      readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
    )
  ])
);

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
  brands("Hookah.Landings", m.Hookah.Landings, "/hookah");
  add("Coal.Main", m.Coal.Main, "/coal");
  brands("Coal.Types", m.Coal.Types, "/coal");
  brands("Coal.Brands", m.Coal.Brands, null);
  add("Accessory.Main", m.Accessory.Main, "/accessory");
  for (const [type, node] of Object.entries(m.Accessory.Types)) {
    add(`Accessory.Types.${type}`, node, `/accessory/${type}`);
    brands(`Accessory.Types.${type}.Brands`, node.Brands, `/accessory/${type}`);
    for (const [subtype, subnode] of Object.entries(node.Subtypes ?? {})) {
      const base = `/accessory/${type}/${subtype}`;
      add(`Accessory.Types.${type}.Subtypes.${subtype}`, subnode, base);
      brands(
        `Accessory.Types.${type}.Subtypes.${subtype}.Brands`,
        subnode.Brands,
        base
      );
    }
  }
  add("Bong.Main", m.Bong.Main, "/bong");
  for (const [type, node] of Object.entries(m.Bong.Types)) {
    add(`Bong.Types.${type}`, node, `/bong/${type}`);
    for (const [landing, subnode] of Object.entries(node.Landings ?? {}))
      add(
        `Bong.Types.${type}.Landings.${landing}`,
        subnode,
        `/bong/${type}/${landing}`
      );
  }
  add("Pod.Main", m.Pod?.Main, "/pod");
  for (const [type, node] of Object.entries(m.Pod?.Types ?? {})) {
    add(`Pod.Types.${type}`, node, `/pod/${type}`);
    brands(`Pod.Types.${type}.Brands`, node.Brands, `/pod/${type}`);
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

  test(`${locale} listing FAQs carry distinct internal links`, () => {
    const pages = listingPages(m);
    assert.ok(pages.length > 100);
    for (const { key, node, own } of pages) {
      const hrefs = faqLinks(node, locale)
        .filter((part) => typeof part !== "string")
        .map((part) => part.href);
      adviseDetails(
        "faq-links",
        `${locale} ${key}`,
        faqLinksAdvice(new Set(hrefs).size)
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
    const links = faqLinks(m.Home.Main, locale).filter(
      (part) => typeof part !== "string"
    );
    const hrefs = links.map((part) => part.href);
    const delivery = `/${locale}/delivery-payment`;
    const others = hrefs.filter((href) => href !== delivery);
    assert.equal(new Set(others).size, others.length);
    const deliveryAnchors = links
      .filter((part) => part.href === delivery)
      .map((part) => part.text);
    const anchorCount = new Set(deliveryAnchors).size;
    assert.equal(anchorCount, deliveryAnchors.length);
    adviseDetails(
      "faq-links",
      `${locale} Home.Main`,
      faqLinksAdvice(new Set(hrefs).size),
      anchorCount > 2 &&
        `${anchorCount} distinct delivery anchors (guide: at most 2)`
    );
    for (const href of hrefs) {
      assert.match(href, new RegExp(`^/${locale}/`));
      assert.ok(isLiveRoute(m, href), `${href} is not live`);
    }
    assert.ok(hrefs.includes(`/${locale}/delivery-payment`));
  });

  test(`${locale} main category FAQs link the delivery page`, () => {
    for (const ns of ["Hookah", "Coal", "Accessory", "Bong"]) {
      const hrefs = faqLinks(messages[locale][ns].Main, locale)
        .filter((part) => typeof part !== "string")
        .map((part) => part.href);
      assert.ok(hrefs.includes(`/${locale}/delivery-payment`), ns);
    }
  });
}

for (const locale of ["uk", "ru"]) {
  test(`${locale} pod hub, type and brand FAQs are checked as listing pages`, () => {
    const m = messages[locale];
    const keys = listingPages(m)
      .map(({ key }) => key)
      .filter((key) => key.startsWith("Pod."));
    assert.deepEqual(keys.sort(), [
      "Pod.Main",
      "Pod.Types.kartrydzhi",
      "Pod.Types.kartrydzhi.Brands.elf-bar",
      "Pod.Types.pod-systemy",
      "Pod.Types.pod-systemy.Brands.elf-bar",
      "Pod.Types.pod-systemy.Brands.lost-vape",
      "Pod.Types.pod-systemy.Brands.vaporesso"
    ]);
    const hrefs = faqLinks(m.Pod.Main, locale)
      .filter((part) => typeof part !== "string")
      .map((part) => part.href);
    assert.ok(hrefs.includes(`/${locale}/delivery-payment`), "Pod");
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
    "/uk/bong/unknown-type",
    "/uk/bong/hryndery/sklyani",
    "/uk/bong/bonhy/unknown-landing",
    "/uk/bong/bonhy/toString",
    "/uk/bong/bonhy/sklyani/extra",
    "/uk/blog/unknown-article",
    "/uk/hookah/yahya/extra",
    "/uk/hookah/kyiv/extra",
    "/uk/hookah/unknown-city"
  ]) {
    assert.equal(isLiveRoute(m, path), false, path);
  }
  for (const path of [
    "/uk",
    "/uk/delivery-payment",
    "/uk/hookah/gramm",
    "/uk/hookah/kyiv",
    "/uk/hookah/odesa",
    "/uk/hookah/lutsk",
    "/uk/hookah/nerzhaviyucha-stal",
    "/uk/tobacco/swipe",
    "/uk/coal/kokosove/ignis",
    "/uk/accessory/chasha/lavart",
    "/uk/bong",
    "/uk/bong/papir-ta-konusy",
    "/uk/bong/bonhy/z-perkolyatorom",
    "/uk/blog/shcho-take-kalaud"
  ]) {
    assert.equal(isLiveRoute(m, path), true, path);
  }
});

const INFO_PAGES = {
  Delivery: "delivery-payment",
  Returns: "returns",
  Contacts: "contacts",
  About: "about"
};

const textLinks = (text, locale) =>
  parseFaqText(text, locale)
    .flat()
    .filter((part) => typeof part !== "string")
    .map((part) => part.href);

const infoTexts = (m) => [
  ...Object.entries(INFO_PAGES).map(([namespace, own]) => ({
    key: `Pages.${namespace}`,
    own,
    texts: m.Pages[namespace].sections.flatMap((section) => {
      assert.doesNotMatch(section.title, /\]\(/, section.title);
      return [...(section.paragraphs ?? []), ...(section.items ?? [])];
    })
  })),
  { key: "Blog.intro", own: "blog", texts: [m.Blog.intro] }
];

const wordCount = (texts) =>
  texts
    .join(" ")
    .replace(/\]\([^)]*\)/g, "")
    .split(/\s+/)
    .filter((word) => /\p{L}/u.test(word)).length;

for (const locale of ["uk", "ru"]) {
  const m = messages[locale];

  test(`${locale} info page and blog intro links are live, local and distinct`, () => {
    for (const { key, own, texts } of infoTexts(m)) {
      const hrefs = texts.flatMap((text) => textLinks(text, locale));
      assert.ok(
        texts.some((text) => text.trim()),
        key
      );
      assert.equal(new Set(hrefs).size, hrefs.length, `${key} repeats a link`);
      adviseDetails(
        "link-density",
        `${locale} ${key}`,
        linkDensityAdvice(wordCount(texts), hrefs.length)
      );
      for (const href of hrefs) {
        assert.match(href, new RegExp(`^/${locale}/`), `${key}: ${href}`);
        assert.ok(isLiveRoute(m, href), `${key}: ${href} is not live`);
        assert.notEqual(href, `/${locale}/${own}`, `${key} links to itself`);
      }
      for (const text of texts) {
        for (const part of parseFaqText(text, locale).flat()) {
          if (typeof part === "string")
            assert.doesNotMatch(part, /\]\(/, `${key}: unparsed link`);
        }
      }
    }
  });

  test(`${locale} delivery and about texts state the dispatch city and cross-link`, () => {
    const pages = Object.fromEntries(
      infoTexts(m).map(({ key, texts }) => [key, texts])
    );
    assert.ok(
      pages["Pages.Delivery"]
        .join(" ")
        .includes(locale === "uk" ? "з Києва" : "из Киева")
    );
    const about = pages["Pages.About"].flatMap((text) =>
      textLinks(text, locale)
    );
    for (const path of [
      "hookah",
      "coal",
      "accessory",
      "tobacco",
      "delivery-payment",
      "returns",
      "blog"
    ])
      assert.ok(about.includes(`/${locale}/${path}`), `About → ${path}`);
    const delivery = pages["Pages.Delivery"].flatMap((text) =>
      textLinks(text, locale)
    );
    for (const path of ["hookah", "coal", "accessory", "tobacco"])
      assert.ok(delivery.includes(`/${locale}/${path}`), `Delivery → ${path}`);
    for (const key of ["Pages.Returns", "Pages.Contacts"]) {
      const hrefs = pages[key].flatMap((text) => textLinks(text, locale));
      assert.ok(
        hrefs.includes(`/${locale}/delivery-payment`) ||
          hrefs.includes(`/${locale}/contacts`),
        key
      );
    }
  });
}

const LEGAL_BANNED =
  /купи|купу|покупа|найкращ|лучш|дешев|вигідн|выгодн|знижк|скидк|акці|акци|промо|здоров|шкод|вред|безпечн|безопасн/i;
const POD_LEGAL_BANNED = new RegExp(
  LEGAL_BANNED.source.replace(
    "купи|",
    "купите|купіть|купи(?![а-яёіїєґ])|замовляй|недорог|закажи|заказывай|замов(?![а-яёіїєґ])|замовте|придбай|"
  ),
  "i"
);

const GUIDES = [
  { key: "Bong.Main", own: "/bong", h1: (m) => m.Bong.title },
  {
    own: "/pod/pod-systemy",
    key: "Pod.Types.pod-systemy",
    h1: (m) => m.Pod.Types["pod-systemy"].title,
    legal: POD_LEGAL_BANNED
  },
  {
    own: "/tobacco/swipe",
    key: "Tobacco.Brands.swipe",
    h1: (m) => m.Tobacco.Brands.swipe.heading,
    legal: LEGAL_BANNED
  }
];
const guideWords = (texts) =>
  texts
    .join(" ")
    .replace(/\]\([^)]*\)/g, "")
    .split(/\s+/)
    .filter((word) => /[\p{L}\d]/u.test(word)).length;

for (const locale of ["uk", "ru"]) {
  const m = messages[locale];

  test(`${locale} bong hub, pod systems and Swipe guides link live pages and keep a neutral tone`, () => {
    for (const { own, key, h1, legal } of GUIDES) {
      const { sections } = key.split(".").reduce((node, part) => node[part], m);
      assert.ok(Array.isArray(sections) && sections.length >= 2, own);
      const titles = sections.map(({ title }) => title);
      assert.equal(new Set(titles).size, titles.length, `${own} titles`);
      assert.ok(!titles.includes(h1(m)), `${own} repeats the H1`);
      const texts = sections.flatMap(({ title, paragraphs, items }) => {
        assert.ok(title?.trim(), own);
        assert.doesNotMatch(title, /\]\(/, `${own}: ${title}`);
        assert.ok(paragraphs?.length > 0, `${own}: ${title}`);
        return [...paragraphs, ...(items ?? [])];
      });
      const words = guideWords(texts);
      assert.ok(words > 0, `/${locale}${own} text`);
      adviseUnless(
        words >= 150 && words <= 700,
        "text-length",
        `${locale} ${key}`,
        `${words} words (guide: 150–700)`
      );
      const hrefs = texts.flatMap((text) =>
        parseFaqText(text, locale)
          .flat()
          .filter((part) => typeof part !== "string")
          .map((part) => part.href)
      );
      adviseDetails(
        "link-density",
        `${locale} ${key}`,
        linkDensityAdvice(words, hrefs.length)
      );
      assert.equal(new Set(hrefs).size, hrefs.length, `${own} repeats a link`);
      for (const href of hrefs) {
        assert.match(href, new RegExp(`^/${locale}/`), `${own}: ${href}`);
        assert.notEqual(href, `/${locale}${own}`, `${own} links to itself`);
        assert.ok(isLiveRoute(m, href), `${own}: ${href} is not live`);
      }
      for (const text of [...titles, ...texts]) {
        assert.doesNotMatch(text, /\d+\s*(грн|₴)/, `${own}: ${text}`);
        if (legal) assert.doesNotMatch(text, legal, `${own}: ${text}`);
      }
      if (legal)
        assert.ok(
          texts.some((text) => AGE_LINE.test(text)),
          `${own} age limit`
        );
    }
  });
}
