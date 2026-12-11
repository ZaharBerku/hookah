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
const CITY_SLUGS = [...LANDING_SECTIONS.hookah.indexable];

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

// The one delivery sentence each category hub keeps may name every city that has its own pages.
const HUB_TEXTS = [
  /^Hookah\.Main\.sections\./,
  /^Coal\.Main\.sections\./,
  /^Tobacco\.Main\.sections\./,
  /^Accessory\.Main\.faq\./
];
const MAX_ELSEWHERE = 1;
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
// Pod texts still awaiting the same cleanup on their own branch.
const PENDING = new Set([
  "Pod.Main.sections.5.paragraphs.0",
  "Pod.Main.faq.5.subtitle",
  "Pod.Types.pod-systemy.faq.3.subtitle",
  "Pod.Types.pod-systemy.Landings.z-ekranom.faq.2.subtitle",
  "Pod.Types.pod-systemy.Landings.z-knopkoiu.faq.2.subtitle",
  "Pod.Types.kartrydzhi.faq.3.subtitle",
  "Pod.Types.kartrydzhi.Landings.dlia-elfx.faq.2.subtitle",
  "Pod.Types.kartrydzhi.Landings.0-6-om.faq.2.subtitle",
  "Pod.Types.kartrydzhi.Landings.0-8-om.faq.2.subtitle"
]);

const strings = (node, path = [], found = []) => {
  if (typeof node === "string") found.push([path, node]);
  else if (node && typeof node === "object")
    for (const [key, value] of Object.entries(node))
      strings(value, [...path, key], found);
  return found;
};

const isCityForm = (path) =>
  CITY_SLUGS.includes(path.at(-2)) && CITY_FORM_KEYS.has(path.at(-1));
const sentencesOf = (text) => text.split(/(?<=[.!?])\s+/);
const countCities = (locale, text) =>
  CITIES[locale].filter((city) => city.test(text)).length;

test("every city with its own pages has a name pattern", () => {
  for (const locale of LOCALES)
    assert.deepEqual(
      Object.keys(PAGE_CITIES[locale]).sort(),
      [...CITY_SLUGS].sort(),
      locale
    );
});

for (const locale of LOCALES) {
  const texts = strings(messages[locale])
    .filter(([path]) => !isCityForm(path))
    .map(([path, text]) => [path.join("."), text])
    .filter(([key]) => !PENDING.has(key));
  const hubOf = (key) => HUB_TEXTS.find((hub) => hub.test(key));

  test(`no ${locale} text outside the hub delivery sentences names more than one city`, () => {
    for (const [key, text] of texts) {
      if (!hubOf(key)) {
        const named = countCities(locale, text);
        assert.ok(named <= MAX_ELSEWHERE, `${key} names ${named} cities`);
      }
    }
  });

  test(`each ${locale} hub has exactly one delivery sentence naming every city with its own pages`, () => {
    const listings = HUB_TEXTS.map((hub) =>
      texts
        .filter(([key]) => hub.test(key))
        .flatMap(([key, text]) =>
          sentencesOf(text)
            .filter((sentence) => countCities(locale, sentence) > MAX_ELSEWHERE)
            .map((sentence) => ({ key, text, sentence }))
        )
    );
    for (const [index, found] of listings.entries()) {
      assert.equal(found.length, 1, `${HUB_TEXTS[index]} has ${found.length}`);
      const [{ key, text, sentence }] = found;
      for (const slug of CITY_SLUGS)
        assert.match(sentence, PAGE_CITIES[locale][slug], `${key}: ${slug}`);
      assert.equal(countCities(locale, sentence), CITY_SLUGS.length, key);
      assert.match(text, /\/delivery-payment\)/, key);
    }
    const sentences = listings.map(([{ sentence }]) => sentence);
    assert.equal(new Set(sentences).size, sentences.length);
  });
}
