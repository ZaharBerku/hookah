import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { isLiveRoute } from "./support/live-routes.mjs";
import { createLoader, src } from "./support/load-tsx.mjs";

const LOCALES = ["uk", "ru"];
const messages = Object.fromEntries(
  LOCALES.map((locale) => [
    locale,
    JSON.parse(
      readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
    )
  ])
);

const load = createLoader({});
const { LANDING_SECTIONS, getCatalogLandingMessages, landingCities } = load(
  resolve(src, "utils/catalog/catalogLandings.ts")
);
const { parseFaqText } = load(resolve(src, "utils/faqText.ts"));

const PAGES = {
  bong: { path: "bong/bonhy/kyiv", category: "bong/bonhy" },
  coal: { path: "coal/kyiv", category: "coal" }
};
const SECTIONS = Object.keys(PAGES);

const KYIV = { uk: /Київ|Києв/, ru: /Киев/ };
const BUY = { uk: /купити/i, ru: /купить/i };
const COURIER = { uk: /кур'єр/i, ru: /курьер/i };
const BRANCH = { uk: /відділен/i, ru: /отделени/i };
const NOVA_POSHTA = { uk: /Нов(а|ої|у|ою) пошт/, ru: /Нов(ая|ой|ую) почт/ };
const BANNED = {
  uk: [
    /самовивіз/i,
    /(?<!\p{L})склад(у|і|ом|ах)?(?!\p{L})/iu,
    /адрес/i,
    /в день замовлення/i,
    /безкоштовн/i,
    /широкий асортимент/i,
    /ідеальн/i,
    /безпечн|нешкідлив|корисн|здоров/i,
    /в наявності/i,
    /\d\s*(грн|₴)/
  ],
  ru: [
    /самовывоз/i,
    /(?<!\p{L})склад(а|е|ом)?(?!\p{L})/iu,
    /адрес/i,
    /в день заказа/i,
    /бесплатн/i,
    /широкий ассортимент/i,
    /идеальн/i,
    /безопасн|безвредн|полезн|здоров/i,
    /в наличии/i,
    /\d\s*(грн|₴)/
  ]
};

// Pinned legal wording every bong page repeats on purpose.
const BONG_PURPOSE = [
  "для курильних сумішей і трав'яних зборів",
  "для курительных смесей и травяных сборов"
];
const plain = (text) => text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
const unpinned = (texts) =>
  texts.map((text) =>
    BONG_PURPOSE.reduce(
      (result, phrase) => result.replaceAll(phrase, " "),
      plain(text)
    )
  );
const hrefs = (text, locale) =>
  parseFaqText(text, locale)
    .flat()
    .filter((part) => typeof part !== "string")
    .map((part) => part.href);
const wordCount = (texts) =>
  texts
    .map(plain)
    .join(" ")
    .split(/\s+/)
    .filter((word) => /\p{L}/u.test(word)).length;
const sentencesOf = (texts) =>
  texts.flatMap((text) => plain(text).split(/(?<=[.:;?!])\s+/));
const wordsOf = (text) =>
  plain(text)
    .toLowerCase()
    .replace(/[’ʼ`]/g, "'")
    .match(/[\p{L}\p{N}']+/gu) ?? [];
const phrasesOf = (texts, size = 6) =>
  new Set(
    texts.flatMap((text) => {
      const words = wordsOf(text);
      return words
        .slice(0, Math.max(words.length - size + 1, 0))
        .map((_, index) => words.slice(index, index + size).join(" "));
    })
  );
const withoutSiteName = (title) => title.replace(/ \| Hookah Store$/, "");
const sectionTexts = (sections = []) =>
  sections.flatMap(({ title, paragraphs }) => [
    ...(title ? [title] : []),
    ...paragraphs
  ]);
const faqTexts = (faq = []) =>
  faq.flatMap(({ title, subtitle }) => [title, subtitle]);
const bodyOf = (entry) =>
  [...entry.delivery, ...entry.sections].flatMap(
    ({ paragraphs }) => paragraphs
  );
const pageTexts = (entry) => [
  entry.title,
  withoutSiteName(entry.Metadata.title),
  entry.Metadata.description,
  ...sectionTexts(entry.delivery),
  ...sectionTexts(entry.sections),
  ...faqTexts(entry.faq)
];
const entryOf = (locale, section) =>
  messages[locale].CityLandings[section].Cities.kyiv;
const metadataTitles = (node, found = []) => {
  if (node && typeof node === "object") {
    if (typeof node.Metadata?.title === "string")
      found.push(node.Metadata.title);
    for (const value of Object.values(node)) metadataTitles(value, found);
  }
  return found;
};

// Every other text block a catalog page renders, the FAQs of the pages these two sit next to included.
const otherTexts = (m, locale, own) => {
  const found = [];
  const walk = (node, path) => {
    if (!node || typeof node !== "object" || Array.isArray(node)) return;
    for (const [key, value] of Object.entries(node)) {
      const at = `${path}.${key}`;
      if ((key === "sections" || key === "delivery") && Array.isArray(value)) {
        if (!at.startsWith(own))
          found.push({ key: at, texts: sectionTexts(value) });
      } else walk(value, at);
    }
  };
  for (const namespace of [
    "Hookah",
    "Coal",
    "Tobacco",
    "Accessory",
    "Bong",
    "CityLandings"
  ])
    walk(m[namespace], namespace);
  const hookahKyiv = getCatalogLandingMessages(m, "hookah", "kyiv");
  return [
    ...found,
    { key: "hookah/kyiv", texts: pageTexts({ ...hookahKyiv, sections: [] }) },
    { key: "Coal.Main.faq", texts: faqTexts(m.Coal.Main.faq) },
    { key: "Bong.Main.faq", texts: faqTexts(m.Bong.Main.faq) },
    { key: "Bong.Types.bonhy.faq", texts: faqTexts(m.Bong.Types.bonhy.faq) },
    { key: "Hookah.Main.faq", texts: faqTexts(m.Hookah.Main.faq) },
    { key: "Tobacco.Main.faq", texts: faqTexts(m.Tobacco.Main.faq) },
    {
      key: "swipe/kyiv",
      texts: faqTexts(m.CityLandings.swipe.Cities.kyiv.faq)
    }
  ];
};

test("the bong and coal sections open Kyiv only, with texts in both locales", () => {
  for (const section of SECTIONS) {
    assert.deepEqual([...landingCities(section)], ["kyiv"], section);
    for (const locale of LOCALES)
      assert.deepEqual(
        Object.keys(messages[locale].CityLandings[section].Cities),
        ["kyiv"],
        `${locale} ${section}`
      );
  }
});

for (const locale of LOCALES) {
  const m = messages[locale];

  test(`Kyiv bong and coal metadata fits snippets and is unique on the site in ${locale}`, () => {
    const titles = metadataTitles(m);
    const headings = [];
    for (const section of SECTIONS) {
      const entry = entryOf(locale, section);
      const { title, description } = entry.Metadata;
      assert.ok(title.endsWith(" | Hookah Store"), section);
      assert.ok(title.length <= 60, `${section}: ${title.length}`);
      assert.ok(
        description.length >= 120 && description.length <= 160,
        `${section}: ${description.length}`
      );
      for (const text of [entry.title, title, description, entry.name])
        assert.match(text, KYIV[locale], `${section}: ${text}`);
      assert.match(`${entry.title} ${title}`, BUY[locale], section);
      assert.notEqual(entry.title, withoutSiteName(title), section);
      assert.equal(titles.filter((other) => other === title).length, 1);
      assert.notEqual(entry.faqTitle, entry.title, section);
      headings.push(entry.title, entry.faqTitle);
    }
    const hookahKyiv = getCatalogLandingMessages(m, "hookah", "kyiv");
    headings.push(hookahKyiv.title, m.CityLandings.swipe.Cities.kyiv.title);
    assert.equal(new Set(headings).size, headings.length);
  });

  test(`Kyiv bong and coal delivery keeps to the store's terms and its courier list in ${locale}`, () => {
    const courierInKyiv =
      LANDING_SECTIONS.hookah.courierCities.includes("kyiv");
    for (const section of SECTIONS) {
      const entry = entryOf(locale, section);
      const delivery = entry.delivery.flatMap(({ paragraphs }) => paragraphs);
      const text = plain(delivery.join(" "));
      assert.match(text, NOVA_POSHTA[locale], section);
      assert.match(text, /1–2 дн/, section);
      assert.match(text, /1–3 дн/, section);
      for (const number of new Set(text.match(/\d+/g)))
        assert.ok(["1", "2", "3"].includes(number), `${section}: ${number}`);
      const courier = sentencesOf([
        ...delivery,
        ...entry.faq.map(({ subtitle }) => subtitle)
      ]).filter((sentence) => COURIER[locale].test(sentence));
      assert.equal(courier.length > 0, courierInKyiv, section);
      assert.ok(
        courier.some((sentence) => BRANCH[locale].test(sentence)),
        `${section} must keep a branch in the order form`
      );
      const all = plain(pageTexts(entry).join(" "));
      for (const pattern of BANNED[locale])
        assert.doesNotMatch(all, pattern, `${section}: ${pattern}`);
      if (locale === "ru") assert.doesNotMatch(all, /[іїєґІЇЄҐ]/, section);
      else assert.doesNotMatch(all, /[ыэъёЫЭЪЁ]/, section);
    }
    assert.match(
      plain(bodyOf(entryOf(locale, "bong")).join(" ")),
      /18 (років|лет)/
    );
  });

  test(`Kyiv bong and coal links are live, local, distinct and dense enough in ${locale}`, () => {
    for (const section of SECTIONS) {
      const entry = entryOf(locale, section);
      const body = bodyOf(entry);
      const links = body.flatMap((text) => hrefs(text, locale));
      const words = wordCount(body);
      assert.ok(words >= 180 && words <= 320, `${section}: ${words} words`);
      assert.equal(
        new Set(links).size,
        links.length,
        `${section} repeats a link`
      );
      assert.ok(
        links.length >= Math.floor(words / 40) &&
          links.length <= Math.ceil(words / 20),
        `${section} has ${links.length} links for ${words} words`
      );
      assert.ok(entry.faq.length >= 3 && entry.faq.length <= 5, section);
      const faqLinks = entry.faq.flatMap(({ title, subtitle }) => {
        assert.doesNotMatch(title, /\]\(/, section);
        return hrefs(subtitle, locale);
      });
      assert.ok(
        faqLinks.length >= 2 && faqLinks.length <= 5,
        `${section} FAQ has ${faqLinks.length} links`
      );
      assert.equal(new Set(faqLinks).size, faqLinks.length, section);
      for (const href of [...links, ...faqLinks]) {
        assert.match(href, new RegExp(`^/${locale}/`), `${section}: ${href}`);
        assert.notEqual(href, `/${locale}/${PAGES[section].path}`, section);
        assert.ok(isLiveRoute(m, href), `${section}: ${href} is not live`);
      }
      assert.ok(links.includes(`/${locale}/delivery-payment`), section);
      assert.ok(faqLinks.includes(`/${locale}/returns`), section);
      for (const text of [
        ...body,
        ...entry.faq.map(({ subtitle }) => subtitle)
      ])
        for (const part of parseFaqText(text, locale).flat())
          if (typeof part === "string")
            assert.doesNotMatch(part, /\]\(/, `${section}: unparsed link`);
    }
  });

  test(`Kyiv bong and coal pages share no 6-word phrase with each other or other catalog texts in ${locale}`, () => {
    const pages = SECTIONS.map((section) => ({
      section,
      phrases: phrasesOf(unpinned(pageTexts(entryOf(locale, section))))
    }));
    const [first, second] = pages;
    assert.deepEqual(
      [...first.phrases].filter((phrase) => second.phrases.has(phrase)),
      []
    );
    for (const { section, phrases } of pages)
      for (const { key, texts } of otherTexts(
        m,
        locale,
        `CityLandings.${section}.Cities.kyiv`
      )) {
        const shared = [...phrasesOf(texts)].filter((phrase) =>
          phrases.has(phrase)
        );
        assert.deepEqual(shared, [], `${section} / ${key}`);
      }
  });

  test(`the bong type and coal category texts each link their Kyiv page once in ${locale}`, () => {
    for (const [section, sections] of [
      ["bong", m.Bong.Types.bonhy.sections],
      ["coal", m.Coal.Main.sections]
    ]) {
      const links = sections
        .flatMap(({ paragraphs }) => paragraphs)
        .flatMap((text) => hrefs(text, locale));
      assert.equal(
        links.filter((href) => href === `/${locale}/${PAGES[section].path}`)
          .length,
        1,
        section
      );
    }
  });
}

test("uk and ru Kyiv bong and coal pages share one structure and one set of links", () => {
  for (const section of SECTIONS) {
    const shape = (locale) => {
      const entry = entryOf(locale, section);
      return [
        entry.delivery.map(({ paragraphs }) => paragraphs.length),
        entry.sections.map(({ paragraphs }) => paragraphs.length),
        entry.faq.length,
        [...bodyOf(entry), ...entry.faq.map(({ subtitle }) => subtitle)]
          .flatMap((text) => hrefs(text, locale))
          .map((href) => href.replace(/^\/(uk|ru)\//, "/"))
      ];
    };
    assert.deepEqual(shape("ru"), shape("uk"), section);
    for (const path of ["title", "Metadata.title", "Metadata.description"]) {
      const get = (locale) =>
        path
          .split(".")
          .reduce((node, key) => node[key], entryOf(locale, section));
      assert.notEqual(get("ru"), get("uk"), `${section} ${path}`);
    }
  }
});
