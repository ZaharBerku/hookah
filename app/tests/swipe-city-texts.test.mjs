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

const swipeProducts = JSON.parse(
  readFileSync(new URL("./fixtures/swipe-products.json", import.meta.url))
);

const load = createLoader({});
const { CITY_SLUGS, landingCities } = load(
  resolve(src, "utils/catalog/catalogLandings.ts")
);
const { parseFaqText } = load(resolve(src, "utils/faqText.ts"));

const COURIER_CITIES = [
  "kyiv",
  "kharkiv",
  "lviv",
  "odesa",
  "dnipro",
  "zaporizhzhia",
  "vinnytsia",
  "poltava"
];
const CITY_NAMES = {
  uk: {
    kyiv: /Київ|Києв/,
    kharkiv: /Харків|Харков/,
    lviv: /Львів|Львов/,
    odesa: /Одес/,
    dnipro: /Дніпр/,
    zaporizhzhia: /Запоріж/,
    vinnytsia: /Вінниц/,
    zhytomyr: /Житомир/,
    khmelnytskyi: /Хмельниц/,
    poltava: /Полтав/,
    cherkasy: /Черкас/,
    rivne: /Рівн/
  },
  ru: {
    kyiv: /Киев/,
    kharkiv: /Харьков/,
    lviv: /Львов/,
    odesa: /Одесс/,
    dnipro: /Днепр/,
    zaporizhzhia: /Запорож/,
    vinnytsia: /Винниц/,
    zhytomyr: /Житомир/,
    khmelnytskyi: /Хмельниц/,
    poltava: /Полтав/,
    cherkasy: /Черкасс/,
    rivne: /Ровн/
  }
};
const MIX = { uk: /суміш|заправк/i, ru: /смес|заправк/i };
const BUY = { uk: /купити/i, ru: /купить/i };
const COURIER = { uk: /кур'єр/i, ru: /курьер/i };
const ASK = {
  uk: /уточн|спит|питайте|з'ясуйте/i,
  ru: /уточн|спрос|спраш|выясните/i
};
const BRANCH = { uk: /відділен/i, ru: /отделени/i };
const NOVA_POSHTA = { uk: /Нов(а|ої|у|ою) пошт/, ru: /Нов(ая|ой|ую) почт/ };
// Health and safety claims, made-up pickup points and the carrier's own procedures stay off these pages.
const BANNED = {
  uk: [
    /безпечн/i,
    /нешкідлив/i,
    /корисн/i,
    /здоров/i,
    /самовивіз/i,
    /(?<!\p{L})склад(у|і|ом|ах)?(?!\p{L})/iu,
    /(?<!\p{L})акт(і|у|ом|а)?(?!\p{L})/iu,
    /тютюн Swipe/i,
    /широкий асортимент/i,
    /ідеальн/i
  ],
  ru: [
    /безопасн/i,
    /безвредн/i,
    /полезн/i,
    /здоров/i,
    /самовывоз/i,
    /(?<!\p{L})склад(а|е|ом)?(?!\p{L})/iu,
    /(?<!\p{L})акт(е|у|ом|а)?(?!\p{L})/iu,
    /табак Swipe/i,
    /широкий ассортимент/i,
    /идеальн/i
  ]
};
const PRODUCT_LINK = /^\/(uk|ru)\/tobacco\/swipe\/(\d+-[a-z0-9-]+)$/;

const cityName = (locale, slug) =>
  new RegExp(CITY_NAMES[locale][slug].source, "i");
const cityEntry = (locale, slug) =>
  messages[locale].CityLandings.swipe.Cities[slug];
const allSections = (entry) => [...(entry.delivery ?? []), ...entry.sections];
const sectionTexts = (entry) =>
  allSections(entry).flatMap(({ paragraphs }) => paragraphs);
const faqTexts = (entry) => entry.faq.map(({ subtitle }) => subtitle);
const plain = (text) => text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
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
  texts.flatMap((text) => plain(text).split(/(?<=[.:;?])\s+/));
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
const pageTexts = (entry) => [
  entry.title ?? "",
  ...(entry.Metadata
    ? [withoutSiteName(entry.Metadata.title), entry.Metadata.description]
    : []),
  ...(entry.delivery ?? []).flatMap(({ title, paragraphs }) => [
    title,
    ...paragraphs
  ]),
  ...(entry.sections ?? []).flatMap(({ title, paragraphs }) => [
    ...(title ? [title] : []),
    ...paragraphs
  ]),
  ...(entry.faq ?? []).flatMap(({ title, subtitle }) => [title, subtitle])
];
const pairs = (items) =>
  items.flatMap((first, index) =>
    items.slice(index + 1).map((second) => [first, second])
  );
const linkOf = (href) => href.replace(/^\/(uk|ru)\//, "/");

const metadataTitles = (node, found = []) => {
  if (node && typeof node === "object") {
    if (typeof node.Metadata?.title === "string")
      found.push(node.Metadata.title);
    for (const value of Object.values(node)) metadataTitles(value, found);
  }
  return found;
};

test("every Swipe city landing has texts in both locales", () => {
  assert.deepEqual([...landingCities("swipe")], [...CITY_SLUGS]);
  for (const locale of LOCALES) {
    assert.deepEqual(Object.keys(messages[locale].CityLandings.swipe.Cities), [
      ...CITY_SLUGS
    ]);
  }
});

for (const locale of LOCALES) {
  const swipe = messages[locale].CityLandings.swipe;

  test(`Swipe city pages name the brand, a mix and their own city only in ${locale}`, () => {
    for (const slug of CITY_SLUGS) {
      const entry = cityEntry(locale, slug);
      const own = cityName(locale, slug);
      const intro = entry.delivery[0].paragraphs[0];
      for (const [field, text] of [
        ["H1", entry.title],
        ["title", entry.Metadata.title],
        ["intro", intro]
      ]) {
        assert.match(text, /Swipe|Свайп/, `${slug} ${field}`);
        assert.match(text, own, `${slug} ${field}`);
        assert.match(text, MIX[locale], `${slug} ${field}`);
      }
      assert.match(entry.name, own, slug);
      const all = plain(pageTexts(entry).join(" "));
      for (const other of CITY_SLUGS.filter((city) => city !== slug))
        assert.doesNotMatch(
          all,
          CITY_NAMES[locale][other],
          `${slug}: ${other}`
        );
      for (const pattern of BANNED[locale])
        assert.doesNotMatch(all, pattern, `${slug}: ${pattern}`);
      assert.match(all, /18/, `${slug} names the age limit`);
    }
  });

  test(`Swipe city delivery blocks keep to the store's delivery terms in ${locale}`, () => {
    for (const slug of CITY_SLUGS) {
      const entry = cityEntry(locale, slug);
      const texts = entry.delivery.flatMap(({ paragraphs }) => paragraphs);
      const text = plain(texts.join(" "));
      assert.match(text, NOVA_POSHTA[locale], slug);
      assert.match(text, /1–2 дн/, slug);
      assert.match(text, /1–3 дн/, slug);
      for (const number of new Set(text.match(/\d+/g)))
        assert.ok(
          ["1", "2", "3", "18"].includes(number),
          `${slug} quotes ${number}, which the delivery terms do not have`
        );
      const courier = sentencesOf(texts).filter((sentence) =>
        COURIER[locale].test(sentence)
      );
      assert.ok(courier.length > 0, `${slug} says nothing about a courier`);
      if (COURIER_CITIES.includes(slug)) {
        assert.ok(
          courier.some((sentence) => BRANCH[locale].test(sentence)),
          `${slug} must keep a branch in the address field`
        );
      } else {
        for (const sentence of sentencesOf(pageTexts(entry)))
          if (COURIER[locale].test(sentence))
            assert.match(
              sentence,
              ASK[locale],
              `${slug} may only send the courier question to the manager`
            );
      }
      const links = [...sectionTexts(entry), ...faqTexts(entry)].flatMap(
        (part) => hrefs(part, locale)
      );
      assert.ok(links.includes(`/${locale}/delivery-payment`), slug);
      assert.ok(links.includes(`/${locale}/returns`), slug);
    }
  });

  test(`Swipe city links are live, local, distinct and dense enough in ${locale}`, () => {
    for (const slug of CITY_SLUGS) {
      const entry = cityEntry(locale, slug);
      const texts = sectionTexts(entry);
      const links = texts.flatMap((text) => hrefs(text, locale));
      const words = wordCount(texts);
      assert.equal(new Set(links).size, links.length, `${slug} repeats a link`);
      assert.ok(
        links.length >= Math.floor(words / 34) &&
          links.length <= Math.ceil(words / 20),
        `${slug} has ${links.length} links for ${words} words`
      );
      const faqLinks = faqTexts(entry).flatMap((text) => hrefs(text, locale));
      assert.ok(
        faqLinks.length >= 2 && faqLinks.length <= 5,
        `${slug} FAQ has ${faqLinks.length} links`
      );
      for (const href of [...links, ...faqLinks]) {
        assert.match(href, new RegExp(`^/${locale}/`), `${slug}: ${href}`);
        assert.notEqual(href, `/${locale}/tobacco/swipe/${slug}`, slug);
        const product = href.match(PRODUCT_LINK);
        if (product)
          assert.ok(
            swipeProducts[locale].includes(product[2]),
            `${slug}: ${href} is not a Swipe product in the catalog`
          );
        else
          assert.ok(
            isLiveRoute(messages[locale], href),
            `${slug}: ${href} is not live`
          );
      }
      for (const text of [...texts, ...faqTexts(entry)]) {
        for (const part of parseFaqText(text, locale).flat()) {
          if (typeof part === "string")
            assert.doesNotMatch(part, /\]\(/, `${slug}: unparsed link`);
        }
      }
    }
  });

  test(`Swipe city metadata is unique on the site and fits search snippets in ${locale}`, () => {
    const titles = metadataTitles(messages[locale]);
    for (const slug of CITY_SLUGS) {
      const entry = cityEntry(locale, slug);
      const { title, description } = entry.Metadata;
      const own = cityName(locale, slug);
      assert.ok(title.endsWith(" | Hookah Store"), slug);
      assert.ok(title.length <= 60, `${slug}: ${title.length}`);
      assert.ok(
        description.length >= 100 && description.length <= 160,
        `${slug}: ${description.length}`
      );
      for (const [field, text] of [
        ["H1", entry.title],
        ["title", title],
        ["description", description]
      ]) {
        assert.match(text, BUY[locale], `${slug} ${field}`);
        assert.match(text, own, `${slug} ${field}`);
      }
      for (const text of [entry.title, title]) {
        assert.match(text, /Swipe/, slug);
        assert.doesNotMatch(text, /Свайп/, slug);
      }
      assert.notEqual(entry.title, withoutSiteName(title), slug);
      const [opening] = sentencesOf([entry.delivery[0].paragraphs[0]]);
      assert.match(opening, BUY[locale], `${slug} opening sentence`);
      assert.match(opening, own, `${slug} opening sentence`);
      assert.match(
        [description, entry.delivery[0].paragraphs[0]].join(" "),
        /18/,
        `${slug} names the age limit up front`
      );
      const body = [...sectionTexts(entry), ...faqTexts(entry)].join(" ");
      assert.equal(
        body.match(/Свайп/g)?.length ?? 0,
        1,
        `${slug} names the Cyrillic spelling once`
      );
      assert.equal(
        titles.filter((other) => other === title).length,
        1,
        `${slug} title is used twice`
      );
    }
    const headings = CITY_SLUGS.map((slug) => cityEntry(locale, slug).title);
    const descriptions = CITY_SLUGS.map(
      (slug) => cityEntry(locale, slug).Metadata.description
    );
    assert.equal(new Set(headings).size, headings.length);
    assert.equal(new Set(descriptions).size, descriptions.length);
  });

  test(`Swipe city pages share no 6-word phrase with each other, Swipe, mixes or hookah pages in ${locale}`, () => {
    const m = messages[locale];
    const others = [
      { key: "tobacco/swipe", texts: pageTexts(m.Tobacco.Brands.swipe) },
      {
        key: "tobacco/swipe links",
        texts: swipe.Links.sections.flatMap(({ title, paragraphs }) => [
          title,
          ...paragraphs
        ])
      },
      { key: "tobacco", texts: pageTexts(m.Tobacco.Main) },
      { key: "hookah", texts: pageTexts(m.Hookah.Main) },
      ...Object.entries(m.Hookah.Landings).map(([key, entry]) => ({
        key: `hookah/${key}`,
        texts: pageTexts(entry)
      }))
    ];
    const cities = CITY_SLUGS.map((slug) => ({
      key: slug,
      texts: pageTexts(cityEntry(locale, slug))
    }));
    const shared = (first, second) => {
      const phrases = phrasesOf(second.texts);
      return [...phrasesOf(first.texts)].filter((phrase) =>
        phrases.has(phrase)
      );
    };
    for (const [first, second] of pairs(cities))
      assert.deepEqual(shared(first, second), [], `${first.key}/${second.key}`);
    for (const city of cities)
      for (const other of others)
        assert.deepEqual(shared(city, other), [], `${city.key}/${other.key}`);
  });

  test(`Swipe city pages keep headings, questions and sentences to themselves in ${locale}`, () => {
    const pages = CITY_SLUGS.map((slug) => {
      const entry = cityEntry(locale, slug);
      return {
        slug,
        headings: allSections(entry).map(({ title }) => title),
        questions: entry.faq.map(({ title }) => title),
        sentences: sentencesOf([...sectionTexts(entry), ...faqTexts(entry)])
      };
    });
    for (const [first, second] of pairs(pages))
      for (const key of ["headings", "questions", "sentences"])
        assert.deepEqual(
          first[key].filter((item) => second[key].includes(item)),
          [],
          `${first.slug}/${second.slug} ${key}`
        );
  });

  test(`city landings head their FAQ with a heading of their own in ${locale}`, () => {
    const headings = CITY_SLUGS.map((slug) => {
      const { title, faqTitle } = cityEntry(locale, slug);
      assert.equal(typeof faqTitle, "string", slug);
      assert.ok(faqTitle.length > 0, slug);
      assert.notEqual(faqTitle, title, slug);
      assert.doesNotMatch(faqTitle, /купити|купить/i, slug);
      return faqTitle;
    });
    assert.equal(new Set(headings).size, headings.length);
  });

  test(`the Swipe brand page city text links the delivery page and holds one city list in ${locale}`, () => {
    assert.equal(typeof swipe.crumb, "string");
    assert.equal(swipe.Links.label, undefined);
    const paragraphs = swipe.Links.sections.flatMap(
      ({ paragraphs }) => paragraphs
    );
    assert.deepEqual(
      paragraphs.flatMap((text) => hrefs(text, locale)),
      [`/${locale}/delivery-payment`]
    );
    assert.equal(
      paragraphs.filter((text) => text.includes("{citiesOf}")).length,
      1
    );
  });
}

test("uk and ru Swipe city pages share one structure and one set of links", () => {
  for (const slug of CITY_SLUGS) {
    const shape = (locale) => {
      const entry = cityEntry(locale, slug);
      return [
        entry.delivery.map(({ paragraphs }) => paragraphs.length),
        entry.sections.map(({ paragraphs }) => paragraphs.length),
        entry.faq.length,
        [...sectionTexts(entry), ...faqTexts(entry)]
          .flatMap((text) => hrefs(text, locale))
          .map(linkOf)
      ];
    };
    assert.deepEqual(shape("ru"), shape("uk"), slug);
  }
});
