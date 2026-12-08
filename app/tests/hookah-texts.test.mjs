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

const COURIER = { uk: /кур'єр/i, ru: /курьер/i };
// Instructions to ask or tell the manager something, which the delivery terms never ask for.
const ASK_MANAGER = {
  uk: /уточн|спит|питайте|з'ясуйте|скажіть|попросіть|повідомте|домовтеся/i,
  ru: /уточн|спрос|спраш|выясните|скажите|попросите|сообщите|договоритесь/i
};
const BUY = { uk: /купити кальян/giu, ru: /купить кальян/giu };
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

const THIN_STOCK = JSON.parse(
  readFileSync(new URL("./fixtures/thin-stock-hookahs.json", import.meta.url))
).map(({ name, pattern }) => [name, new RegExp(pattern, "iu")]);

const NOVA_POSHTA = { uk: /Нов(а|ої|у|ою) пошт/, ru: /Нов(ая|ой|ую) почт/ };

const metadataTitles = (node, found = []) => {
  if (node && typeof node === "object") {
    if (typeof node.Metadata?.title === "string")
      found.push(node.Metadata.title);
    for (const value of Object.values(node)) metadataTitles(value, found);
  }
  return found;
};

const { getCatalogLandingMessages, LANDING_SECTIONS } = load(
  resolve(src, "utils/catalog/catalogLandings.ts")
);
const COURIER_CITIES = LANDING_SECTIONS.hookah.courierCities;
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
const otherPagesOf = (locale) =>
  pagesOf(locale).filter(({ key }) => !CITY_SLUGS.includes(key));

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
// The prices block as it renders, with numbers in place of its slots.
const priceTexts = (entry) =>
  Object.values(entry.prices ?? {}).map((text) =>
    text.replace(/\{\w+\}/g, "1000")
  );
const cityTexts = (entry) => [
  ...sectionTexts(entry),
  ...priceTexts(entry),
  ...(entry.shafts ? [entry.shafts.title, entry.shafts.note] : [])
];
const sentencesOf = (texts) =>
  texts.flatMap((text) => plain(text).split(/(?<=[.:;?])\s+/));
const faqTexts = (entry) => entry.faq.map(({ subtitle }) => subtitle);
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
const withoutSiteName = (title) => title.replace(/ \| Hookah Store$/, "");
const everyText = (entry) => [
  entry.title ?? "",
  ...(entry.Metadata ? [entry.Metadata.title, entry.Metadata.description] : []),
  ...allSections(entry).flatMap(({ title }) => [title]),
  ...cityTexts(entry),
  ...(entry.faqTitle ? [entry.faqTitle] : []),
  ...entry.faq.flatMap(({ title, subtitle }) => [title, subtitle])
];
const pageTexts = (entry) => [
  entry.title ?? "",
  ...(entry.Metadata
    ? [withoutSiteName(entry.Metadata.title), entry.Metadata.description]
    : []),
  ...allSections(entry).flatMap(({ title }) => [title]),
  ...cityTexts(entry),
  ...entry.faq.flatMap(({ title, subtitle }) => [title, subtitle])
];

// Ukrainian в/у: в after a vowel or before one, у after a consonant and before в, ф or льв.
const UK_VOWEL = /[аеєиіїоуюя]$/i;
const takesU = (word) => /^(в|ф|льв)/i.test(word);
const startsVowel = (word) => /^[аеєиіїоуюя]/i.test(word);
const euphonyOf = (before, word) =>
  takesU(word) ? "у" : startsVowel(word) || UK_VOWEL.test(before) ? "в" : "у";

for (const locale of LOCALES) {
  const m = messages[locale];

  test(`hookah page texts have sections and FAQ in ${locale}`, () => {
    for (const { key, entry } of pagesOf(locale)) {
      const city = CITY_SLUGS.includes(key);
      if (city) {
        assert.deepEqual(entry.sections, [], key);
        assert.equal(entry.delivery.length, 1, key);
        assert.ok(entry.delivery[0].items.length >= 7, key);
      } else {
        assert.ok(entry.sections.length >= 1, key);
      }
      for (const { title, paragraphs } of allSections(entry)) {
        assert.ok(title.length > 0 && !title.includes("]("), key);
        assert.ok(paragraphs.length >= 1, `${key}: ${title}`);
      }
      const min = key === "Main" ? 4 : city ? 4 : 3;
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
      const city = CITY_SLUGS.includes(key);
      const texts = city ? cityTexts(entry) : sectionTexts(entry);
      const links = texts.flatMap((text) => hrefs(text, locale));
      const words = wordCount(texts);
      assert.equal(new Set(links).size, links.length, `${key} repeats a link`);
      if (!city)
        assert.ok(
          links.length >= Math.floor(words / 34) &&
            links.length <= Math.ceil(words / 20),
          `${key} has ${links.length} links for ${words} words`
        );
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

  test(`every city has the name forms the city template asks for in ${locale}`, () => {
    const slots = new Set(
      JSON.stringify(m.Hookah.CityPage)
        .match(/\{\w+\}/g)
        .map((slot) => slot.slice(1, -1))
    );
    const prices = ["min", "max", "midLow", "midHigh"];
    const forms = [...slots].filter(
      (slot) => slot !== "slug" && !prices.includes(slot)
    );
    assert.deepEqual(
      forms.sort(),
      (locale === "uk"
        ? ["in", "inAfterVowel", "intoAfterVowel"]
        : ["in", "into"]
      ).sort()
    );
    for (const slug of CITY_SLUGS) {
      const own = m.Hookah.Landings[slug];
      for (const form of ["name", ...forms]) {
        assert.equal(typeof own[form], "string", `${slug} ${form}`);
        assert.match(own[form], CITY_NAMES[locale][slug], `${slug} ${form}`);
      }
      for (const form of forms)
        assert.match(
          own[form],
          locale === "uk" ? /^[ув] \p{Lu}/u : /^во? \p{Lu}/u,
          `${slug} ${form}`
        );
      const entry = entryOf(locale, slug);
      const filled = JSON.stringify(entry).match(/\{\w+\}/g) ?? [];
      assert.ok(
        filled.every((slot) => prices.includes(slot.slice(1, -1))),
        `${slug} leaves ${filled.join(" ")}`
      );
    }
  });

  test(`city landings speak only about their own city in ${locale}`, () => {
    for (const slug of CITY_SLUGS) {
      const entry = entryOf(locale, slug);
      const own = [
        entry.title,
        entry.Metadata.title,
        entry.Metadata.description,
        ...sectionTexts(entry)
      ].join(" ");
      assert.match(own, CITY_NAMES[locale][slug], slug);
      const all = plain([entry.name, ...everyText(entry)].join(" "));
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

  test(`a city landing FAQ does not repeat its own page text in ${locale}`, () => {
    for (const slug of CITY_SLUGS) {
      const entry = entryOf(locale, slug);
      assert.deepEqual(
        sharedWith(sentencesOf(faqTexts(entry)), sentencesOf(cityTexts(entry))),
        [],
        slug
      );
    }
  });

  test(`city pages differ only in their city from one template in ${locale}`, () => {
    const generic = (slug, text) =>
      Object.values(m.Hookah.Landings[slug])
        .filter((value) => typeof value === "string")
        .sort((a, b) => b.length - a.length)
        .reduce(
          (result, value) => result.replaceAll(value, "{city}"),
          text.replaceAll(`/${slug})`, "/{slug})")
        );
    const shapes = CITY_SLUGS.map((slug) => {
      const entry = entryOf(locale, slug);
      const courier = COURIER_CITIES.includes(slug);
      const faq = courier
        ? entry.faq.filter((_, index) => index !== 2)
        : entry.faq;
      const items = courier
        ? entry.delivery[0].items.filter((_, index) => index !== 1)
        : entry.delivery[0].items;
      return generic(
        slug,
        JSON.stringify({
          ...entry,
          faq,
          delivery: [{ ...entry.delivery[0], items }],
          name: ""
        })
      ).replace(
        /"(name|of|to|in|into|inAfterVowel|intoAfterVowel)":"\{city\}",?/g,
        ""
      );
    });
    for (const [index, shape] of shapes.entries())
      assert.equal(shape, shapes[0], CITY_SLUGS[index]);
  });

  test(`the city template shares no 6-word phrase with /hookah or its price and material pages in ${locale}`, () => {
    const city = phrasesOf(pageTexts(entryOf(locale, "kyiv")), 6);
    for (const { key, entry } of otherPagesOf(locale)) {
      assert.deepEqual(
        [...phrasesOf(pageTexts(entry), 6)].filter((phrase) =>
          city.has(phrase)
        ),
        [],
        key
      );
    }
  });

  test(`city pages state the delivery terms in one block of about 150 to 300 words in ${locale}`, () => {
    for (const { key, entry } of pagesOf(locale)) {
      if (!CITY_SLUGS.includes(key))
        assert.equal(entry.delivery, undefined, `${key} has a city block`);
    }
    for (const slug of CITY_SLUGS) {
      const { delivery, faq, title } = entryOf(locale, slug);
      assert.equal(delivery.length, 1, slug);
      const [{ paragraphs, items }] = delivery;
      assert.equal(paragraphs.length, 1, slug);
      const words = wordCount([...paragraphs, ...items]);
      assert.ok(words >= 140 && words <= 300, `${slug}: ${words} words`);
      assert.match(paragraphs[0], CITY_NAMES[locale][slug], slug);
      const text = plain(
        [delivery[0].title, ...paragraphs, ...items].join(" ")
      );
      const answers = plain(faqTexts({ faq }).join(" "));
      for (const fact of [text, answers]) {
        assert.match(fact, NOVA_POSHTA[locale], slug);
        assert.match(fact, /1–2 дн/, `${slug} dispatch`);
        assert.match(fact, /1–3 дн/, `${slug} transit`);
        assert.match(
          fact,
          locale === "uk" ? /накладен/ : /наложенн/,
          `${slug} cash on delivery`
        );
        assert.match(
          fact,
          locale === "uk" ? /картк/ : /карт[уаы]/,
          `${slug} card`
        );
        assert.match(fact, /14 дн/, `${slug} returns`);
      }
      assert.match(
        text,
        locale === "uk" ? /сплачує отримувач/ : /оплачивает получатель/
      );
      assert.match(
        answers,
        locale === "uk" ? /оплачує отримувач/ : /оплачивает получатель/
      );
      assert.match(text, locale === "uk" ? /поштомат/ : /почтомат/);
      assert.match(
        text,
        locale === "uk"
          ? /лише онлайн: магазину чи власного пункту видачі .+ немає/
          : /только онлайн: магазина или собственного пункта выдачи .+ нет/
      );
      assert.match(
        answers,
        locale === "uk"
          ? /не має фізичного магазину/
          : /нет физического магазина/
      );
      assert.doesNotMatch(text, BANNED[locale][3], slug);
      const links = [...paragraphs, ...items].flatMap((part) =>
        hrefs(part, locale)
      );
      for (const page of ["delivery-payment", "returns", "contacts"])
        assert.ok(links.includes(`/${locale}/${page}`), `${slug}: ${page}`);
      assert.notEqual(delivery[0].title, title);
    }
  });

  test(`city landings name a courier only where the delivery page does in ${locale}`, () => {
    const deliveryPage = m.Pages.Delivery.sections[0].paragraphs[0];
    const courierSentence = plain(deliveryPage)
      .split(/(?<=\.)\s+/)
      .find((sentence) => COURIER[locale].test(sentence));
    for (const slug of CITY_SLUGS) {
      const entry = entryOf(locale, slug);
      const listed = CITY_NAMES[locale][slug].test(courierSentence);
      assert.equal(COURIER_CITIES.includes(slug), listed, slug);
      const courier = [
        ...cityTexts(entry),
        ...entry.faq.flatMap(({ title, subtitle }) => [title, subtitle])
      ].filter((text) => COURIER[locale].test(text));
      if (listed) {
        assert.ok(courier.length >= 2, `${slug} must state the courier`);
        for (const text of courier)
          assert.match(text, CITY_NAMES[locale][slug], text);
        assert.ok(
          entry.faq.some(
            ({ title, subtitle }) =>
              COURIER[locale].test(title) &&
              hrefs(subtitle, locale).includes(`/${locale}/delivery-payment`)
          ),
          `${slug} courier answer links the delivery page`
        );
      } else assert.deepEqual(courier, [], slug);
    }
    assert.equal(COURIER_CITIES.length, 8);
  });

  test(`city landings never tell the buyer to ask or tell the manager in ${locale}`, () => {
    for (const slug of CITY_SLUGS) {
      for (const text of everyText(entryOf(locale, slug)))
        assert.doesNotMatch(
          plain(text),
          ASK_MANAGER[locale],
          `${slug}: ${text}`
        );
    }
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

  test(`city landings build no copy on hookahs that are about to sell out in ${locale}`, () => {
    for (const slug of CITY_SLUGS) {
      const texts = [
        entryOf(locale, slug).name,
        ...everyText(entryOf(locale, slug))
      ].join(" ");
      for (const [name, pattern] of THIN_STOCK)
        assert.doesNotMatch(texts, pattern, `${slug}: ${name}`);
    }
  });

  test(`no hookah text paragraph reads as a list of links in ${locale}`, () => {
    for (const slug of CITY_SLUGS) {
      for (const text of cityTexts(entryOf(locale, slug)))
        assert.ok(
          hrefs(text, locale).length <=
            Math.max(1, Math.floor(wordCount([text]) / 12)),
          `${slug}: ${hrefs(text, locale).length} links in ${wordCount([text])} words`
        );
    }
  });

  test(`hookah texts avoid filler and invented local claims in ${locale}`, () => {
    for (const { key, entry } of pagesOf(locale)) {
      const text = everyText(entry).join(" ");
      for (const pattern of BANNED[locale])
        assert.doesNotMatch(text, pattern, key);
    }
  });

  test(`city landings head their FAQ with a plain delivery heading in ${locale}`, () => {
    const headings = CITY_SLUGS.map((slug) => {
      const { title, faqTitle } = entryOf(locale, slug);
      const own = m.Hookah.Landings[slug];
      assert.equal(
        faqTitle,
        locale === "uk"
          ? `Питання про доставку ${own.intoAfterVowel}`
          : `Вопросы о доставке ${own.into}`,
        slug
      );
      assert.notEqual(faqTitle, title, slug);
      return faqTitle;
    });
    assert.equal(new Set(headings).size, headings.length);
  });

  test(`city pages use the buying phrase once in the title, once in the heading and at most once in the text in ${locale}`, () => {
    for (const slug of CITY_SLUGS) {
      const entry = entryOf(locale, slug);
      const count = (text) => text.match(BUY[locale])?.length ?? 0;
      assert.equal(count(entry.Metadata.title), 1, slug);
      assert.equal(count(entry.title), 1, slug);
      const body = [
        ...allSections(entry).map(({ title }) => title),
        ...cityTexts(entry),
        entry.faqTitle,
        ...entry.faq.flatMap(({ title, subtitle }) => [title, subtitle])
      ].join(" ");
      assert.ok(count(plain(body)) <= 1, `${slug}: ${count(plain(body))}`);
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
      const { title, description } = Metadata;
      const { in: place } = m.Hookah.Landings[slug];
      assert.equal(
        heading,
        locale === "uk"
          ? `Купити кальян ${place} з доставкою`
          : `Купить кальян ${place} с доставкой`,
        slug
      );
      assert.equal(
        title,
        locale === "uk"
          ? `Купити кальян ${place} з доставкою Новою поштою | Hookah Store`
          : `Купить кальян ${place} с доставкой Новой почтой | Hookah Store`,
        slug
      );
      assert.notEqual(heading, withoutSiteName(title), slug);
      assert.match(description, CITY_NAMES[locale][slug], slug);
      assert.match(description, locale === "uk" ? /купити/i : /купить/i, slug);
      assert.match(description, NOVA_POSHTA[locale], slug);
      assert.ok(
        description.length >= 120 && description.length <= 160,
        `${slug}: ${description.length}`
      );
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
        0,
        `${slug} title is used by another page`
      );
    const headings = CITY_SLUGS.map((slug) => entryOf(locale, slug).title);
    assert.equal(new Set(headings).size, headings.length);
  });
}

test("Ukrainian city texts put в or у before the city as the sounds around it ask", () => {
  for (const slug of CITY_SLUGS) {
    const own = messages.uk.Hookah.Landings[slug];
    const entry = entryOf("uk", slug);
    const text = plain(everyText(entry).join(" \n "));
    const bare = new Set(
      ["in", "inAfterVowel", "intoAfterVowel"].map((form) =>
        own[form].replace(/^[ув] /, "")
      )
    );
    let checked = 0;
    for (const word of bare) {
      for (const match of text.matchAll(
        new RegExp(`(\\S+) ([ув]) ${word}(?!\\p{L})`, "gu")
      )) {
        const [, before, preposition] = match;
        assert.equal(
          preposition,
          euphonyOf(before.replace(/[^\p{L}]+$/u, ""), word),
          `${slug}: ${match[0]}`
        );
        checked++;
      }
    }
    assert.ok(checked >= 8, `${slug}: ${checked}`);
  }
});

test("the Ukrainian name forms follow the same в/у rule", () => {
  for (const slug of CITY_SLUGS) {
    const own = messages.uk.Hookah.Landings[slug];
    for (const [form, before] of [
      ["in", "кальян"],
      ["inAfterVowel", "видачі"],
      ["intoAfterVowel", "доставку"]
    ]) {
      const word = own[form].slice(2);
      assert.equal(own[form][0], euphonyOf(before, word), `${slug} ${form}`);
    }
  }
});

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
