import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { isLiveRoute } from "./support/live-routes.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const { createElement } = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");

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
const { HOOKAH_LANDINGS } = load(
  resolve(src, "utils/catalog/hookahLandings.ts")
);
const { parseFaqText } = load(resolve(src, "utils/faqText.ts"));
const SLUGS = HOOKAH_LANDINGS.map(({ slug }) => slug);
const CITY_SLUGS = [
  "kyiv",
  "kharkiv",
  "lviv",
  "odesa",
  "dnipro",
  "zaporizhzhia",
  "vinnytsia",
  "zhytomyr",
  "khmelnytskyi",
  "poltava",
  "cherkasy",
  "rivne"
];

const CITIES = {
  uk: [
    /Київ|Києв/,
    /Харків|Харков/,
    /Одес/,
    /Дніпр/,
    /Львів|Львов/,
    /Запоріж/,
    /Вінниц/,
    /Полтав/
  ],
  ru: [
    /Киев/,
    /Харьков/,
    /Одесс/,
    /Днепр/,
    /Львов/,
    /Запорож/,
    /Винниц/,
    /Полтав/
  ]
};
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
    rivne: /Ровн|Ривн/
  }
};
// Delivery terms are quoted in digits only, so a spelled-out count is a made-up figure.
const NUMBER_WORDS = {
  uk: /(?<![\p{L}'’])(один|одна|одне|одного|одну|два|дві|двох|двома|три|трьох|трьома|чотири|чотирьох|п'ять|п'яти|п'ятьох|шість|шести|сім|семи|вісім|восьми|дев'ять|десять|десяти|чотирнадцять|обидва|обидві|обох)(?![\p{L}'’])/iu,
  ru: /(?<!\p{L})(один|одна|одно|одного|одну|два|две|двух|двумя|три|трех|трёх|тремя|четыре|четырех|пять|пяти|шесть|семь|восемь|девять|десять|десяти|четырнадцать|оба|обе|обоих)(?!\p{L})/iu
};
const BANNED = {
  uk: [
    /широкий асортимент/i,
    /ідеальн/i,
    /за доступною ціною/i,
    /самовивіз/i,
    /в день замовлення/i,
    /наш магазин у/i
  ],
  ru: [
    /широкий ассортимент/i,
    /идеальн/i,
    /по доступной цене/i,
    /самовывоз/i,
    /в день заказа/i,
    /наш магазин в/i
  ]
};
// A warehouse hints at a pickup point, a damage act is carrier procedure, and a
// summed day range ignores weekends; none of them is on the store's own pages.
const CITY_BANNED = {
  uk: [
    /(?<!\p{L})склад(у|і|ом|ах)?(?!\p{L})/iu,
    /(?<!\p{L})акт(і|у|ом|а)?(?!\p{L})/iu,
    /від [^.]{0,15} до [^.]{0,15} дн/
  ],
  ru: [
    /(?<!\p{L})склад(а|е|ом)?(?!\p{L})/iu,
    /(?<!\p{L})акт(е|у|ом|а)?(?!\p{L})/iu,
    /от [^.]{0,15} до [^.]{0,15} дн/
  ]
};

const HOOKAH_WORD = /кальян/giu;
const HOOKAH_OR_SHAFT = /кальян|шахт/giu;
const ACCESSORY_WORDS = {
  uk: [
    /чаш/giu,
    /калауд/giu,
    /колб/giu,
    /шланг/giu,
    /мундштук/giu,
    /ущільнюв/giu,
    /вугіл/giu,
    /щипц/giu,
    /суміш/giu
  ],
  ru: [
    /чаш/giu,
    /калауд/giu,
    /колб/giu,
    /шланг/giu,
    /мундштук/giu,
    /уплотнит/giu,
    /угол|угл[ия]/giu,
    /щипц/giu,
    /смес/giu
  ]
};

const pagesOf = (locale) => {
  const { Hookah } = messages[locale];
  return [
    { key: "Main", own: "hookah", entry: Hookah.Main },
    ...SLUGS.map((slug) => ({
      key: slug,
      own: `hookah/${slug}`,
      entry: Hookah.Landings[slug]
    }))
  ];
};

const hrefs = (text, locale) =>
  parseFaqText(text, locale)
    .flat()
    .filter((part) => typeof part !== "string")
    .map((part) => part.href);

const plain = (text) => text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
const wordCount = (texts) =>
  texts
    .map(plain)
    .join(" ")
    .split(/\s+/)
    .filter((word) => /\p{L}/u.test(word)).length;
const allSections = (entry) => [...(entry.delivery ?? []), ...entry.sections];
const sectionTexts = (entry) =>
  allSections(entry).flatMap(({ paragraphs }) => paragraphs);
const sentencesOf = (texts) =>
  texts.flatMap((text) => plain(text).split(/(?<=[.:;?])\s+/));
const faqTexts = (entry) => entry.faq.map(({ subtitle }) => subtitle);
const pairs = (items) =>
  items.flatMap((first, index) =>
    items.slice(index + 1).map((second) => [first, second])
  );
const sharedWith = (first, second) =>
  first.filter((item) => second.includes(item));
const wordsOf = (text) =>
  plain(text)
    .toLowerCase()
    .replace(/[’ʼ`]/g, "'")
    .match(/[\p{L}\p{N}']+/gu) ?? [];
const phrasesOf = (texts, size) =>
  new Set(
    texts.flatMap((text) => {
      const words = wordsOf(text);
      return words
        .slice(0, Math.max(words.length - size + 1, 0))
        .map((_, index) => words.slice(index, index + size).join(" "));
    })
  );
const pageTexts = (entry) => [
  entry.title ?? "",
  ...(entry.Metadata ? [entry.Metadata.title, entry.Metadata.description] : []),
  ...allSections(entry).flatMap(({ title, paragraphs }) => [
    title,
    ...paragraphs
  ]),
  ...entry.faq.flatMap(({ title, subtitle }) => [title, subtitle])
];

for (const locale of LOCALES) {
  const m = messages[locale];

  test(`hookah page texts have sections and FAQ in ${locale}`, () => {
    for (const { key, entry } of pagesOf(locale)) {
      assert.ok(entry.sections.length >= 1, key);
      for (const { title, paragraphs } of entry.sections) {
        assert.ok(title.length > 0 && !title.includes("]("), key);
        assert.ok(paragraphs.length >= 1, `${key}: ${title}`);
      }
      const min = key === "Main" ? 4 : 3;
      assert.ok(
        entry.faq.length >= min && entry.faq.length <= 5,
        `${key} has ${entry.faq.length} questions`
      );
    }
    const main = plain(
      [...sectionTexts(m.Hookah.Main), ...faqTexts(m.Hookah.Main)].join(" ")
    );
    assert.ok(main.length >= 3000 && main.length <= 5500, `${main.length}`);
  });

  test(`hookah section links are live, local, distinct and dense enough in ${locale}`, () => {
    for (const { key, own, entry } of pagesOf(locale)) {
      const texts = sectionTexts(entry);
      const links = texts.flatMap((text) => hrefs(text, locale));
      const words = wordCount(texts);
      assert.equal(new Set(links).size, links.length, `${key} repeats a link`);
      assert.ok(
        links.length >= Math.floor(words / 34) &&
          links.length <= Math.ceil(words / 20),
        `${key} has ${links.length} links for ${words} words`
      );
      for (const href of links) {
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

  test(`hookah pages name delivery cities and link delivery in ${locale}`, () => {
    const sentences = [];
    for (const { key, entry } of pagesOf(locale)) {
      const all = [...sectionTexts(entry), ...faqTexts(entry)];
      const links = all.flatMap((text) => hrefs(text, locale));
      assert.ok(links.includes(`/${locale}/delivery-payment`), key);
      if (CITY_SLUGS.includes(key)) continue;
      const sentence = all
        .flatMap((text) => plain(text).split(/(?<=\.)\s+/))
        .find(
          (part) => CITIES[locale].filter((city) => city.test(part)).length >= 4
        );
      assert.ok(sentence, `${key} names no delivery cities`);
      sentences.push(sentence);
    }
    assert.equal(new Set(sentences).size, sentences.length);
  });

  test(`the city landings are the registry landings without a filter in ${locale}`, () => {
    assert.deepEqual(
      HOOKAH_LANDINGS.filter(({ filter }) => filter === null).map(
        ({ slug }) => slug
      ),
      CITY_SLUGS
    );
    assert.deepEqual(Object.keys(CITY_NAMES[locale]), CITY_SLUGS);
  });

  test(`city landings speak only about their own city in ${locale}`, () => {
    for (const slug of CITY_SLUGS) {
      const entry = m.Hookah.Landings[slug];
      const own = [
        entry.title,
        entry.Metadata.title,
        entry.Metadata.description,
        ...sectionTexts(entry)
      ].join(" ");
      assert.match(own, CITY_NAMES[locale][slug], slug);
      const all = plain(
        [
          entry.name,
          own,
          ...allSections(entry).map(({ title }) => title),
          ...entry.faq.flatMap(({ title, subtitle }) => [title, subtitle])
        ].join(" ")
      );
      for (const pattern of CITY_BANNED[locale])
        assert.doesNotMatch(all, pattern, slug);
      for (const other of CITY_SLUGS.filter((city) => city !== slug))
        assert.doesNotMatch(
          all,
          CITY_NAMES[locale][other],
          `${slug}: ${other}`
        );
    }
  });

  test(`city landings are about hookahs first and the extras come last in ${locale}`, () => {
    for (const slug of CITY_SLUGS) {
      const { sections, faq } = m.Hookah.Landings[slug];
      const text = plain(
        [
          ...sections.flatMap(({ title, paragraphs }) => [
            title,
            ...paragraphs
          ]),
          ...faq.flatMap(({ title, subtitle }) => [title, subtitle])
        ].join(" ")
      );
      const count = (pattern) => text.match(pattern)?.length ?? 0;
      assert.ok(count(HOOKAH_WORD) >= 6, `${slug}: ${count(HOOKAH_WORD)}`);
      for (const pattern of ACCESSORY_WORDS[locale])
        assert.ok(
          count(HOOKAH_OR_SHAFT) > count(pattern),
          `${slug} says ${pattern} more often than hookah`
        );

      const hookahPart = sections.slice(0, -1).flatMap((s) => s.paragraphs);
      const extras = sections.at(-1).paragraphs;
      assert.ok(hookahPart.length > 0, slug);
      assert.ok(
        wordCount(hookahPart) >= 2 * wordCount(extras),
        `${slug}: ${wordCount(hookahPart)} hookah words, ${wordCount(extras)} extra`
      );
      const hookahLinks = hookahPart.flatMap((text) => hrefs(text, locale));
      assert.ok(
        hookahLinks.some((href) => href.startsWith(`/${locale}/hookah/`)),
        `${slug} links no hookah page`
      );
      assert.ok(
        extras
          .flatMap((text) => hrefs(text, locale))
          .includes(`/${locale}/tobacco/swipe/${slug}`),
        `${slug} skips the Swipe page of its city`
      );
    }
  });

  test(`no two city landings share a heading, question or sentence in ${locale}`, () => {
    const pages = CITY_SLUGS.map((slug) => {
      const entry = m.Hookah.Landings[slug];
      return {
        slug,
        headings: allSections(entry).map(({ title }) => title),
        questions: entry.faq.map(({ title }) => title),
        sentences: sentencesOf([...sectionTexts(entry), ...faqTexts(entry)])
      };
    });
    for (const [first, second] of pairs(pages)) {
      const pair = `${first.slug}/${second.slug}`;
      for (const key of ["headings", "questions", "sentences"])
        assert.deepEqual(
          sharedWith(first[key], second[key]),
          [],
          `${pair} ${key}`
        );
    }
  });

  test(`city landings share no 6-word phrase with each other or another hookah page in ${locale}`, () => {
    const pages = pagesOf(locale).map(({ key, entry }) => ({
      key,
      phrases: phrasesOf(pageTexts(entry), 6)
    }));
    for (const [first, second] of pairs(pages)) {
      if (!CITY_SLUGS.includes(first.key) && !CITY_SLUGS.includes(second.key))
        continue;
      assert.deepEqual(
        [...first.phrases].filter((phrase) => second.phrases.has(phrase)),
        [],
        `${first.key}/${second.key}`
      );
    }
  });

  test(`a city landing FAQ does not repeat its own page text in ${locale}`, () => {
    for (const slug of CITY_SLUGS) {
      const entry = m.Hookah.Landings[slug];
      assert.deepEqual(
        sharedWith(
          sentencesOf(faqTexts(entry)),
          sentencesOf(sectionTexts(entry))
        ),
        [],
        slug
      );
    }
  });

  test(`each city landing has its own delivery block in ${locale}`, () => {
    for (const { key, entry } of pagesOf(locale)) {
      if (!CITY_SLUGS.includes(key))
        assert.equal(entry.delivery, undefined, `${key} has a city block`);
    }
    for (const slug of CITY_SLUGS) {
      const { delivery } = m.Hookah.Landings[slug];
      assert.ok(delivery?.length >= 3, `${slug} delivery sections`);
      const texts = delivery.flatMap(({ paragraphs }) => paragraphs);
      const text = plain(
        [...delivery.map(({ title }) => title), ...texts].join(" ")
      );
      assert.ok(wordCount(texts) >= 250, `${slug}: ${wordCount(texts)} words`);
      assert.match(text, CITY_NAMES[locale][slug], slug);
      assert.match(
        text,
        locale === "uk" ? /Нов(а|ої|у) пошт/ : /Нов(ая|ой|ую) почт/
      );
      assert.match(text, /14 дн/, `${slug} names the return window`);
      assert.deepEqual(
        [...new Set(text.match(/\d+/g))].sort(),
        ["1", "14", "2", "3"],
        `${slug} quotes a number the delivery terms do not have`
      );
      assert.doesNotMatch(text, NUMBER_WORDS[locale], slug);
      const links = texts.flatMap((part) => hrefs(part, locale));
      for (const page of ["delivery-payment", "returns", "contacts"])
        assert.ok(links.includes(`/${locale}/${page}`), `${slug}: ${page}`);
    }
  });

  test(`hookah texts avoid filler and invented local claims in ${locale}`, () => {
    for (const { key, entry } of pagesOf(locale)) {
      const text = [
        entry.title ?? "",
        ...(entry.Metadata
          ? [entry.Metadata.title, entry.Metadata.description]
          : []),
        ...allSections(entry).flatMap(({ title, paragraphs }) => [
          title,
          ...paragraphs
        ]),
        ...entry.faq.flatMap(({ title, subtitle }) => [title, subtitle])
      ].join(" ");
      for (const pattern of BANNED[locale])
        assert.doesNotMatch(text, pattern, key);
    }
  });

  test(`hookah landing metadata fits search snippets in ${locale}`, () => {
    for (const slug of SLUGS) {
      const { title, description } = m.Hookah.Landings[slug].Metadata;
      assert.ok(title.endsWith(" | Hookah Store"), slug);
      assert.ok(title.length <= 60, `${slug}: ${title.length}`);
      assert.ok(description.length <= 155, `${slug}: ${description.length}`);
    }
  });
}

test("uk and ru hookah texts share one structure", () => {
  const shape = (locale) =>
    pagesOf(locale).map(({ key, entry }) => [
      key,
      entry.sections.map(({ paragraphs }) => paragraphs.length),
      (entry.delivery ?? []).map(({ paragraphs }) => paragraphs.length),
      entry.faq.length
    ]);
  assert.deepEqual(shape("ru"), shape("uk"));
});

test("SectionText renders headings and internal links, and nothing when empty", () => {
  const { SectionText } = createLoader({
    "next/link": ({ href, className, children }) =>
      createElement("a", { href, className }, children)
  })(resolve(src, "componets/organisms/SectionText/index.tsx"));
  const markup = renderToStaticMarkup(
    createElement(SectionText, {
      locale: "ru",
      sections: [
        {
          title: "First block",
          paragraphs: [
            "Read [the guide](/blog/yak-vybraty-kalian) first.",
            "Plain."
          ]
        },
        { title: "Second block", paragraphs: ["[Unsafe](https://example.com)"] }
      ]
    })
  );
  assert.equal(markup.match(/<h2[^>]*>/g).length, 2);
  assert.match(markup, /<h2[^>]*>First block<\/h2>/);
  assert.match(
    markup,
    /Read <a href="\/ru\/blog\/yak-vybraty-kalian" class="underline">the guide<\/a> first\./
  );
  assert.equal(markup.match(/<p[^>]*>/g).length, 3);
  assert.doesNotMatch(markup, /example\.com/);
  for (const sections of [undefined, null, []]) {
    assert.equal(
      renderToStaticMarkup(
        createElement(SectionText, { locale: "uk", sections })
      ),
      ""
    );
  }
});
