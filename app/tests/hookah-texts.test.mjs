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
const CITY_SLUGS = HOOKAH_LANDINGS.filter(({ filter }) => filter === null).map(
  ({ slug }) => slug
);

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
  uk: { kyiv: /Київ|Києв/, kharkiv: /Харків|Харков/ },
  ru: { kyiv: /Киев/, kharkiv: /Харьков/ }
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
  texts.flatMap((text) => plain(text).split(/(?<=[.:;])\s+/));
const faqTexts = (entry) => entry.faq.map(({ subtitle }) => subtitle);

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

  test(`city landings speak about their own city and differ in ${locale}`, () => {
    const [first, second] = CITY_SLUGS.map((slug) => m.Hookah.Landings[slug]);
    for (const slug of CITY_SLUGS) {
      const entry = m.Hookah.Landings[slug];
      const other = CITY_SLUGS.find((city) => city !== slug);
      const text = [
        entry.title,
        entry.Metadata.title,
        entry.Metadata.description,
        ...sectionTexts(entry)
      ].join(" ");
      assert.match(text, CITY_NAMES[locale][slug], slug);
      assert.doesNotMatch(text, CITY_NAMES[locale][other], slug);
    }
    const titles = (entry) => entry.faq.map(({ title }) => title);
    const shared = titles(first).filter((title) =>
      titles(second).includes(title)
    );
    assert.deepEqual(shared, []);
    assert.notDeepEqual(
      first.sections.map(({ title }) => title),
      second.sections.map(({ title }) => title)
    );
  });

  test(`each city landing has its own delivery block in ${locale}`, () => {
    for (const { key, entry } of pagesOf(locale)) {
      if (!CITY_SLUGS.includes(key))
        assert.equal(entry.delivery, undefined, `${key} has a city block`);
    }
    const blocks = CITY_SLUGS.map((slug) => {
      const { delivery } = m.Hookah.Landings[slug];
      assert.ok(delivery?.length >= 3, `${slug} delivery sections`);
      const texts = delivery.flatMap(({ paragraphs }) => paragraphs);
      const text = plain(
        [...delivery.map(({ title }) => title), ...texts].join(" ")
      );
      const other = CITY_SLUGS.find((city) => city !== slug);
      assert.ok(wordCount(texts) >= 250, `${slug}: ${wordCount(texts)} words`);
      assert.match(text, CITY_NAMES[locale][slug], slug);
      assert.doesNotMatch(text, CITY_NAMES[locale][other], slug);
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
      const links = texts.flatMap((part) => hrefs(part, locale));
      for (const page of ["delivery-payment", "returns", "contacts"])
        assert.ok(links.includes(`/${locale}/${page}`), `${slug}: ${page}`);
      return { titles: delivery.map(({ title }) => title), texts };
    });
    const [first, second] = blocks;
    assert.deepEqual(
      first.titles.filter((title) => second.titles.includes(title)),
      []
    );
    const shared = sentencesOf(first.texts).filter((sentence) =>
      sentencesOf(second.texts).includes(sentence)
    );
    assert.deepEqual(shared, []);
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
