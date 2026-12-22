import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { advise, adviseUnless } from "./support/advisories.mjs";
import { linkDensityAdvice } from "./support/link-norm.mjs";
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
const { CATALOG_LANDINGS } = load(
  resolve(src, "utils/catalog/catalogLandings.ts")
);
const HOOKAH_LANDINGS = CATALOG_LANDINGS.filter(
  ({ section }) => section === "hookah"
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
const FACT_CHECK = {
  uk: [/самовивіз/i, /в день замовлення/i],
  ru: [/самовывоз/i, /в день заказа/i]
};
const BANNED = {
  uk: [
    /широкий асортимент/i,
    /ідеальн/i,
    /за доступною ціною/i,
    /наш магазин у/i
  ],
  ru: [
    /широкий ассортимент/i,
    /идеальн/i,
    /по доступной цене/i,
    /наш магазин в/i
  ]
};
const EXCLUDED_BRANDS = [
  ["Hi-tech", /hi-?tech/i],
  ["T-Hookah", /t-hookah/i],
  ["Oduman", /oduman/i],
  ["2x2 Hookah", /2x2/i],
  ["Koress", /koress/i],
  ["Mamay Custom", /mamay/i],
  ["Hoob", /(?<!\p{L})hoob(?!\p{L})/iu],
  ["Khalil Mamoon", /khalil/i],
  ["Maklaud", /maklaud/i],
  ["Khmara", /khmara/i],
  ["Alpha Hookah", /alpha[ -]?hookah/i],
  ["Sky Hookah", /sky[ -]?hookah/i],
  ["Amy", /(?<!\p{L})amy(?!\p{L})/iu],
  ["Cascade", /cascade/i],
  ["Kaya", /(?<!\p{L})kaya(?!\p{L})/iu],
  ["Dud", /(?<!\p{L})dud(?!\p{L})/iu],
  ["Nube", /(?<!\p{L})nube(?!\p{L})/iu],
  ["Easy Blow", /easy[ -]?blow/i],
  ["Soft Smoke", /soft[ -]?smoke/i],
  ["Snake", /(?<!\p{L})snake(?!\p{L})/iu],
  ["Paradise", /paradise/i],
  ["Sunpipe", /sunpipe/i]
];

const NOVA_POSHTA = { uk: /Нов(а|ої|у|ою) пошт/, ru: /Нов(ая|ой|ую) почт/ };

const metadataTitles = (node, found = []) => {
  if (node && typeof node === "object") {
    if (typeof node.Metadata?.title === "string")
      found.push(node.Metadata.title);
    for (const value of Object.values(node)) metadataTitles(value, found);
  }
  return found;
};

const { getCatalogLandingMessages } = load(
  resolve(src, "utils/catalog/catalogLandings.ts")
);
const entryOf = (locale, slug) =>
  getCatalogLandingMessages(messages[locale], "hookah", slug);

const pagesOf = (locale) => {
  const { Hookah } = messages[locale];
  return [
    { key: "Main", own: "hookah", entry: Hookah.Main },
    ...SLUGS.map((slug) => ({
      key: slug,
      own: `hookah/${slug}`,
      entry: entryOf(locale, slug)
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
  allSections(entry).flatMap(({ paragraphs, items = [] }) => [
    ...paragraphs,
    ...items
  ]);
const cityTexts = sectionTexts;
const faqTexts = (entry) => entry.faq.map(({ subtitle }) => subtitle);
const withoutSiteName = (title) => title.replace(/ \| Hookah Store$/, "");
const everyText = (entry) => [
  entry.title ?? "",
  ...(entry.Metadata ? [entry.Metadata.title, entry.Metadata.description] : []),
  ...allSections(entry).flatMap(({ title }) => (title ? [title] : [])),
  ...(entry.selectionText ? [entry.selectionText] : []),
  ...cityTexts(entry),
  ...(entry.faqTitle ? [entry.faqTitle] : []),
  ...entry.faq.flatMap(({ title, subtitle }) => [title, subtitle])
];
for (const locale of LOCALES) {
  const m = messages[locale];

  test(`hookah page texts have sections and FAQ in ${locale}`, () => {
    for (const { key, entry } of pagesOf(locale)) {
      const city = CITY_SLUGS.includes(key);
      assert.ok(entry.sections.length >= 1, key);
      for (const { title, paragraphs } of allSections(entry)) {
        if (!city || title !== undefined)
          assert.ok(
            typeof title === "string" &&
              title.length > 0 &&
              !title.includes("]("),
            key
          );
        assert.ok(paragraphs.length >= 1, `${key}: ${title}`);
      }
      const min = key === "Main" ? 4 : city ? 2 : 3;
      assert.ok(
        Array.isArray(entry.faq) && entry.faq.length > 0,
        `${locale} Hookah.${key} FAQ`
      );
      adviseUnless(
        entry.faq.length >= min && entry.faq.length <= 5,
        "faq-size",
        `${locale} Hookah.${key}`,
        `${entry.faq.length} questions (guide: ${min}–5)`
      );
    }
    const main = plain(
      [...sectionTexts(m.Hookah.Main), ...faqTexts(m.Hookah.Main)].join(" ")
    );
    assert.ok(main.trim(), `${locale} Hookah.Main text`);
    adviseUnless(
      main.length >= 3000 && main.length <= 5500,
      "text-length",
      `${locale} Hookah.Main`,
      `${main.length} characters (guide: 3000–5500)`
    );
  });

  test(`hookah section links are live, local and distinct in ${locale}`, () => {
    for (const { key, own, entry } of pagesOf(locale)) {
      const city = CITY_SLUGS.includes(key);
      const texts = city ? cityTexts(entry) : sectionTexts(entry);
      const links = texts.flatMap((text) => hrefs(text, locale));
      const words = wordCount(texts);
      assert.equal(new Set(links).size, links.length, `${key} repeats a link`);
      const textLinks = links.filter(
        (href) =>
          !CITY_SLUGS.some((slug) => href === `/${locale}/hookah/${slug}`)
      );
      if (!city) {
        const detail = linkDensityAdvice(words, textLinks.length);
        if (detail) advise("link-density", `${locale} Hookah.${key}`, detail);
      }
      for (const href of [
        ...links,
        ...faqTexts(entry).flatMap((text) => hrefs(text, locale))
      ]) {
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

  test(`only the hookah hub lists delivery cities and every hookah page links delivery in ${locale}`, () => {
    for (const { key, entry } of pagesOf(locale)) {
      const all = [...sectionTexts(entry), ...faqTexts(entry)];
      const links = all.flatMap((text) => hrefs(text, locale));
      assert.ok(links.includes(`/${locale}/delivery-payment`), key);
      if (CITY_SLUGS.includes(key)) continue;
      const listing = all
        .flatMap((text) => plain(text).split(/(?<=\.)\s+/))
        .filter(
          (part) => CITIES[locale].filter((city) => city.test(part)).length >= 4
        );
      assert.equal(listing.length, key === "Main" ? 1 : 0, key);
    }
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

  test(`city landings and /hookah never name a brand the store does not carry in ${locale}`, () => {
    for (const { key, entry } of pagesOf(locale)) {
      if (key !== "Main" && !CITY_SLUGS.includes(key)) continue;
      const texts = everyText(entry);
      const links = texts.flatMap((text) => hrefs(text, locale)).join(" ");
      for (const [brand, pattern] of EXCLUDED_BRANDS) {
        assert.doesNotMatch(texts.join(" "), pattern, `${key}: ${brand}`);
        assert.doesNotMatch(links, pattern, `${key} links ${brand}`);
      }
    }
  });

  test(`report link density in hookah city paragraphs in ${locale}`, () => {
    for (const slug of CITY_SLUGS) {
      for (const [index, text] of cityTexts(entryOf(locale, slug)).entries()) {
        const detail = linkDensityAdvice(
          wordCount([text]),
          hrefs(text, locale).length
        );
        if (detail)
          advise(
            "link-density",
            `${locale} hookah/${slug} paragraph ${index + 1}`,
            detail
          );
      }
    }
  });

  test(`hookah texts avoid filler and invented local claims in ${locale}`, () => {
    for (const { key, entry } of pagesOf(locale)) {
      const text = everyText(entry).join(" ");
      for (const pattern of BANNED[locale])
        assert.doesNotMatch(text, pattern, key);
      for (const pattern of FACT_CHECK[locale]) {
        const match = text.match(pattern);
        if (match) advise("fact-check", `${locale} Hookah.${key}`, match[0]);
      }
    }
  });

  test(`hookah landing metadata fits search snippets in ${locale}`, () => {
    for (const slug of SLUGS) {
      const { title, description } = entryOf(locale, slug).Metadata;
      assert.ok(title.endsWith(" | Hookah Store"), slug);
      assert.equal(title.match(/Hookah Store/g).length, 1, slug);
      if (CITY_SLUGS.includes(slug)) continue;
      assert.ok(title.length <= 60, `${slug}: ${title.length}`);
      assert.ok(description.length <= 155, `${slug}: ${description.length}`);
    }
    for (const slug of CITY_SLUGS) {
      const { title: heading, Metadata } = entryOf(locale, slug);
      assert.notEqual(heading, withoutSiteName(Metadata.title), slug);
      assert.match(Metadata.title, CITY_NAMES[locale][slug], slug);
      assert.match(Metadata.description, NOVA_POSHTA[locale], slug);
    }
    const titles = metadataTitles(m);
    for (const key of ["title", "description"]) {
      const values = CITY_SLUGS.map(
        (slug) => entryOf(locale, slug).Metadata[key]
      );
      assert.equal(new Set(values).size, values.length, key);
    }
    for (const slug of CITY_SLUGS)
      assert.equal(
        titles.filter((title) => title === entryOf(locale, slug).Metadata.title)
          .length,
        1,
        `${slug} title is used by another page`
      );
    const headings = CITY_SLUGS.map((slug) => entryOf(locale, slug).title);
    assert.equal(new Set(headings).size, headings.length);
  });
}

test("uk and ru hookah texts share one structure", () => {
  const shape = (locale) =>
    pagesOf(locale).map(({ key, entry }) => [
      key,
      entry.sections.map(({ paragraphs }) => paragraphs.length),
      (entry.delivery ?? []).map(({ paragraphs, items = [] }) => [
        paragraphs.length,
        items.length
      ]),
      Object.keys(entry.prices ?? {}),
      entry.faq.length,
      [...cityTexts(entry), ...faqTexts(entry)].flatMap((text) =>
        hrefs(text, locale).map((href) => href.replace(`/${locale}/`, "/"))
      )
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
        {
          title: "Second block",
          paragraphs: ["[Unsafe](https://example.com)"]
        },
        {
          title: "Facts",
          paragraphs: ["Lead."],
          items: ["One fact.", "See [returns](/returns)."]
        }
      ]
    })
  );
  assert.equal(markup.match(/<h2[^>]*>/g).length, 3);
  assert.match(
    markup,
    /<ul[^>]*><li>One fact\.<\/li><li>See <a href="\/ru\/returns" class="underline">returns<\/a>\.<\/li><\/ul>/
  );
  assert.match(markup, /<h2[^>]*>First block<\/h2>/);
  assert.match(
    markup,
    /Read <a href="\/ru\/blog\/yak-vybraty-kalian" class="underline">the guide<\/a> first\./
  );
  assert.equal(markup.match(/<p[^>]*>/g).length, 4);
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
