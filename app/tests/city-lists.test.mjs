import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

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

const { LANDING_SECTIONS } = createLoader({})(
  resolve(src, "utils/catalog/catalogLandings.ts")
);
const CITY_SLUGS = [...LANDING_SECTIONS.hookah.cities];

const PAGE_CITIES = {
  uk: {
    kyiv: /Київ|Києв/,
    kharkiv: /Харків|Харков/,
    lviv: /Львів|Львов/,
    odesa: /Одес/,
    dnipro: /Дніпр/,
    zaporizhzhia: /Запоріж/,
    vinnytsia: /Вінниц/,
    zhytomyr: /Житомир/,
    khmelnytskyi: /Хмельницьк/,
    poltava: /Полтав/,
    cherkasy: /Черкас/,
    rivne: /Рівн(е|ого|ому)(?!\p{L})/u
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
    khmelnytskyi: /Хмельницк/,
    poltava: /Полтав/,
    cherkasy: /Черкасс/,
    rivne: /Ровно(?!\p{L})/u
  }
};
const OTHER_CITIES = {
  uk: [
    /Чернігів|Чернігов/,
    /Сум(и|ах)(?!\p{L})/u,
    /Луцьк/,
    /Тернопіл|Тернопол/,
    /Ужгород/,
    /Івано-Франків/,
    /Чернівц/,
    /Кропивницьк/,
    /Миколаїв|Миколаєв/,
    /Херсон/,
    /Кременчу/,
    /Біл(а|ій|у|ої) Церкв/,
    /Крив(ий|ого|ому) (Ріг|Рог|Роз)/,
    /Маріупол/,
    /Краматорськ/,
    /Слов.янськ/,
    /Кам.янськ/,
    /Кам.ян(ець|ця|ці)-Поділ/,
    /Мукачев/,
    /Бровар/,
    /Ірпін/,
    /Бердичів|Бердичев/,
    /Нікопол/,
    /Ізмаїл/,
    /Ковел/,
    /Дрогобич/,
    /Уман(ь|і|ю)(?!\p{L})/u
  ],
  ru: [
    /Чернигов/,
    /Сум(ы|ах)(?!\p{L})/u,
    /Луцк/,
    /Тернопол/,
    /Ужгород/,
    /Ивано-Франковск/,
    /Черновц/,
    /Кропивницк/,
    /Николаев/,
    /Херсон/,
    /Кременчуг/,
    /Бел(ая|ой|ую) Церк/,
    /Крив(ой|ого|ом) Ро(г|з)/,
    /Мариупол/,
    /Краматорск/,
    /Славянск/,
    /Каменско/,
    /Камен(ец|ца|це)-Подольск/,
    /Мукачев/,
    /Бровар/,
    /Ирпен/,
    /Бердичев/,
    /Никопол/,
    /Измаил/,
    /Ковел/,
    /Дрогобыч/,
    /Уман(ь|и)(?!\p{L})/u
  ]
};
const CITIES = Object.fromEntries(
  LOCALES.map((locale) => [
    locale,
    [...Object.values(PAGE_CITIES[locale]), ...OTHER_CITIES[locale]]
  ])
);

const HUB_TEXTS = [
  /^Hookah\.Main\.sections\./,
  /^Coal\.Main\.sections\./,
  /^Tobacco\.Main\.sections\./,
  /^Accessory\.Main\.faq\./
];
// Name forms of a city page: one city per string by design.
const CITY_FORM_KEYS = new Set([
  "name",
  "to",
  "of",
  "in",
  "inAfterVowel",
  "intoAfterVowel",
  "title",
  "faqTitle"
]);

// A sentence naming several cities must say something besides the names:
// at least MIN_CONTENT_WORDS words that are not city names, prepositions or
// conjunctions, and one such word per CITIES_PER_CONTENT_WORD cities named.
// The shortest real hub sentence (12 cities, 7 words) sets the ratio.
const MIN_CONTENT_WORDS = 3;
const CITIES_PER_CONTENT_WORD = 2;
const FUNCTION_WORDS = {
  uk: new Set(
    "в у на до з із зі від по за для при про під над між через без біля коло перед після навколо замість крім серед й і та а але або чи ні що як".split(
      " "
    )
  ),
  ru: new Set(
    "в во на до из с со от по за для при про под над между через без около перед после вокруг вместо кроме среди и а но или либо ни что как к ко о об".split(
      " "
    )
  )
};
const LINK = /\[([^\]]*)\]\(([^)]*)\)/g;
const PLACEHOLDER = /\{[^}]*\}/g;
const WORD = /[\p{L}\p{M}][\p{L}\p{M}'’ʼ-]*/gu;
const SENTENCE_END = /(?<=[.!?…]["»”’)]*)\s+(?=[\p{Lu}\d«"“„([{\uE000])/u;
const FACT = /\d|\{[^}]*\}|\]\(/;

// Splits only before a capital, digit or opening mark, so "20 шт. каждого",
// "Макс. количество" and "Awl 2.0" stay whole; dots inside link text are masked.
export function sentencesOf(text) {
  const masked = text.replace(
    LINK,
    (whole, label) =>
      `[${label.replace(/[.!?…]/g, "\uE001")}](${whole.slice(label.length + 3)}`
  );
  return masked
    .split(SENTENCE_END)
    .map((sentence) => sentence.replaceAll("\uE001", "."));
}

const strings = (node, path = [], found = []) => {
  if (typeof node === "string") found.push([path, node]);
  else if (node && typeof node === "object")
    for (const [key, value] of Object.entries(node))
      strings(value, [...path, key], found);
  return found;
};

const isCityForm = (path) =>
  CITY_SLUGS.includes(path.at(-2)) && CITY_FORM_KEYS.has(path.at(-1));

const globalOf = (pattern) =>
  new RegExp(pattern.source, pattern.flags.replace("g", "") + "g");

export function citiesIn(text, locale) {
  const named = new Set();
  const spans = [];
  CITIES[locale].forEach((pattern, index) => {
    for (const match of text.matchAll(globalOf(pattern))) {
      named.add(index);
      spans.push([match.index, match.index + match[0].length]);
    }
  });
  return { count: named.size, spans };
}

export function contentWords(text, locale, spans) {
  return [...text.matchAll(WORD)].filter(
    (word) =>
      !spans.some(
        ([from, to]) => word.index < to && word.index + word[0].length > from
      ) && !FUNCTION_WORDS[locale].has(word[0].toLowerCase())
  );
}

// `container` is the whole string the sentence sits in: the fact may be in the
// neighbouring sentence of the same paragraph or answer.
export function bareCityListReason(sentence, locale, container = sentence) {
  const text = sentence.replace(LINK, "$1").replace(PLACEHOLDER, " ");
  const { count, spans } = citiesIn(text, locale);
  if (count < 2) return null;
  if (!FACT.test(container))
    return `names ${count} cities in a text with no digit, {placeholder} or link`;
  const words = contentWords(text, locale, spans).length;
  const needed = Math.max(
    MIN_CONTENT_WORDS,
    Math.ceil(count / CITIES_PER_CONTENT_WORD)
  );
  return words < needed
    ? `names ${count} cities with ${words} other word${words === 1 ? "" : "s"} (needs ${needed})`
    : null;
}

test("every city with its own pages has a name pattern", () => {
  for (const locale of LOCALES)
    assert.deepEqual(
      Object.keys(PAGE_CITIES[locale]).sort(),
      [...CITY_SLUGS].sort(),
      locale
    );
});

test("every city name form in the messages is detected as that city only", () => {
  for (const locale of LOCALES)
    for (const [slug, forms] of Object.entries(
      messages[locale].CityDelivery.Cities
    ))
      for (const [form, value] of Object.entries(forms)) {
        const { count } = citiesIn(value, locale);
        assert.equal(count, 1, `${locale} ${slug}.${form}: ${value}`);
        assert.match(value, PAGE_CITIES[locale][slug], `${locale} ${slug}`);
      }
});

test("city names in the texts are detected in every case they appear in", () => {
  for (const locale of LOCALES) {
    const roots = Object.values(messages[locale].CityDelivery.Cities)
      .flatMap((forms) => Object.values(forms))
      .flatMap((form) =>
        form.split(" ").filter((word) => /^\p{Lu}/u.test(word))
      )
      .map((word) => word.slice(0, 5));
    for (const [path, text] of strings(messages[locale]))
      if (!isCityForm(path))
        for (const [word] of text.replace(LINK, "$1").matchAll(WORD))
          if (roots.some((root) => word.startsWith(root)))
            assert.ok(
              CITIES[locale].some((pattern) => pattern.test(word)),
              `${locale} ${path.join(".")}: ${word} is not detected as a city`
            );
  }
});

test("sentence splitting keeps abbreviations, decimals and link text whole", () => {
  assert.deepEqual(sentencesOf("Дві. Три? Чотири!"), [
    "Дві.",
    "Три?",
    "Чотири!"
  ]);
  assert.deepEqual(
    sentencesOf("По 20 шт. каждого товара. Макс. количество 5."),
    ["По 20 шт. каждого товара.", "Макс. количество 5."]
  );
  assert.deepEqual(
    sentencesOf("Шило [Awl 2.0](/uk/a) завдовжки 11,5 см. Далі."),
    ["Шило [Awl 2.0](/uk/a) завдовжки 11,5 см.", "Далі."]
  );
  assert.deepEqual(sentencesOf("Ціни [тут. Далі](/uk/a). Кінець."), [
    "Ціни [тут. Далі](/uk/a).",
    "Кінець."
  ]);
  assert.deepEqual(sentencesOf("Так. [Hornet](/uk/a) є."), [
    "Так.",
    "[Hornet](/uk/a) є."
  ]);
});

test("every real sentence is split cleanly", () => {
  for (const locale of LOCALES)
    for (const [path, text] of strings(messages[locale])) {
      const parts = sentencesOf(text);
      for (const sentence of parts) {
        const where = `${locale} ${path.join(".")}: ${sentence}`;
        assert.equal(
          sentence.split("[").length,
          sentence.split("]").length,
          where
        );
        assert.doesNotMatch(sentence, /\]\([^)]*$/, where);
      }
      for (const [kept] of text.matchAll(
        /(?<!\p{L})(шт|[Мм]акс|[Мм]ін|[Мм]ин)\.\s+\p{Ll}/gu
      ))
        assert.ok(
          parts.some((sentence) => sentence.includes(kept)),
          `${locale} ${path.join(".")}: split inside "${kept}"`
        );
    }
});

test("the bare-list check rejects name lists and accepts sentences with facts", () => {
  const bare = "Доставляємо в Київ, Харків, Львів, Одесу.";
  assert.match(bareCityListReason(bare, "uk"), /no digit/);
  assert.match(
    bareCityListReason(
      `${bare.slice(0, -1)} [тут](/uk/delivery-payment).`,
      "uk"
    ),
    /2 other words \(needs 3\)/
  );
  assert.equal(
    bareCityListReason(
      "До Харкова й Дніпра посилка їде {days}, до відділення орієнтовно {branchPrice} грн.",
      "uk"
    ),
    null
  );
  assert.equal(
    bareCityListReason("З Києва посилка їде 1–2 дні. Київ — склад.", "uk"),
    null,
    "one city named twice is not a list"
  );
  assert.equal(
    bareCityListReason(
      "Нова пошта везе замовлення зі складу в Харків, Львів і Одесу.",
      "uk",
      "1–2 дні"
    ),
    null
  );
  const list =
    "Харків, Львів, Одесу, Дніпро, Запоріжжя, Вінницю, Житомир, Хмельницький, Полтаву, Черкаси, Рівне";
  assert.match(
    bareCityListReason(
      `Нова пошта привозить замовлення з Києва в ${list}.`,
      "uk",
      "1–2 дні"
    ),
    /names 12 cities with 4 other words \(needs 6\)/
  );
  assert.equal(
    bareCityListReason(
      `Нова пошта привозить замовлення з Києва в ${list}, а пачки приймають відділення й поштомати.`,
      "uk",
      "1–2 дні"
    ),
    null
  );
  for (const locale of LOCALES) {
    const hub = strings(messages[locale].Hookah.Main.sections)
      .flatMap(([, text]) => sentencesOf(text))
      .find((sentence) => citiesIn(sentence, locale).count === 12);
    assert.ok(hub, `${locale} hookah hub lists every city in one sentence`);
    assert.equal(bareCityListReason(hub, locale), null, hub);
    const names = Object.values(messages[locale].CityDelivery.Cities)
      .map(({ name }) => name)
      .join(", ");
    assert.match(
      bareCityListReason(`${names}.`, locale, hub),
      /cities with \d+ other words?/
    );
  }
});

for (const locale of LOCALES) {
  const texts = strings(messages[locale])
    .filter(([path]) => !isCityForm(path))
    .map(([path, text]) => [path.join("."), text]);

  test(`no ${locale} sentence is a bare list of city names`, () => {
    for (const [key, text] of texts)
      for (const sentence of sentencesOf(text))
        assert.equal(
          bareCityListReason(sentence, locale, text),
          null,
          `${key}: ${sentence}`
        );
  });

  test(`each ${locale} hub keeps a delivery sentence that links the delivery page, worded differently from the other hubs`, () => {
    const deliveryLink = new RegExp(`\\]\\(/${locale}/delivery-payment\\)`);
    const seen = new Map();
    for (const hub of HUB_TEXTS) {
      const found = texts
        .filter(([key]) => hub.test(key))
        .flatMap(([, text]) =>
          sentencesOf(text).filter(
            (sentence) =>
              deliveryLink.test(sentence) ||
              citiesIn(sentence, locale).count > 1
          )
        );
      assert.ok(
        found.some((sentence) => deliveryLink.test(sentence)),
        `${hub} has no delivery sentence with a link`
      );
      for (const sentence of found) {
        assert.ok(
          !seen.has(sentence),
          `${hub} repeats a sentence of ${seen.get(sentence)}`
        );
        seen.set(sentence, hub);
      }
    }
  });
}
