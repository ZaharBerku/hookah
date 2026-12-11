import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const LOCALES = ["uk", "ru"];
const messages = Object.fromEntries(
  LOCALES.map((locale) => [
    locale,
    JSON.parse(
      readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
    )
  ])
);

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
    /Львів|Львов/,
    /Одес/,
    /Дніпр/,
    /Запоріж/,
    /Вінниц/,
    /Житомир/,
    /Хмельницьк/,
    /Полтав/,
    /Черкас/,
    /Рівн(е|ого|ому)(?!\p{L})/u,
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
    /Біл(а|ій|у|ої) Церкв/
  ],
  ru: [
    /Киев/,
    /Харьков/,
    /Львов/,
    /Одесс/,
    /Днепр/,
    /Запорож/,
    /Винниц/,
    /Житомир/,
    /Хмельницк/,
    /Полтав/,
    /Черкасс/,
    /Ровно(?!\p{L})/u,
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
    /Бел(ая|ой|ую) Церк/
  ]
};

// The one delivery sentence each category hub keeps may name every city that has its own pages.
const HUB_TEXTS = [
  /^Hookah\.Main\.sections\./,
  /^Coal\.Main\.sections\./,
  /^Tobacco\.Main\.sections\./,
  /^Accessory\.Main\.faq\./
];
const MAX_ELSEWHERE = 2;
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

for (const locale of LOCALES) {
  test(`no ${locale} text lists more cities than its page allows`, () => {
    for (const [path, text] of strings(messages[locale])) {
      if (isCityForm(path)) continue;
      const key = path.join(".");
      if (PENDING.has(key)) continue;
      const named = CITIES[locale].filter((city) => city.test(text)).length;
      const max = HUB_TEXTS.some((hub) => hub.test(key))
        ? CITY_SLUGS.length
        : MAX_ELSEWHERE;
      assert.ok(named <= max, `${key} names ${named} cities`);
    }
  });

  test(`${locale} hub delivery sentences each name every city with its own pages`, () => {
    const hubs = strings(messages[locale]).filter(([path]) =>
      HUB_TEXTS.some((hub) => hub.test(path.join(".")))
    );
    const listing = hubs.filter(
      ([, text]) =>
        CITIES[locale].filter((city) => city.test(text)).length > MAX_ELSEWHERE
    );
    assert.equal(listing.length, HUB_TEXTS.length);
    for (const [path, text] of listing) {
      const named = CITIES[locale]
        .slice(0, CITY_SLUGS.length)
        .filter((city) => city.test(text)).length;
      assert.equal(named, CITY_SLUGS.length, path.join("."));
      assert.match(text, /\/delivery-payment\)/, path.join("."));
    }
    const sentences = listing.map(([, text]) =>
      text.split(/(?<=\.)\s+/).find((sentence) => /Києв|Киев/.test(sentence))
    );
    assert.equal(new Set(sentences).size, sentences.length);
  });
}
