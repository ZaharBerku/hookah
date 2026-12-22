import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import {
  LOCALES,
  PAGE_CITY_IDS,
  adviseCityList,
  bareCityList,
  citiesIn,
  cityListAdvisory,
  linksOf,
  sentencesOf,
  typedFormsAlreadyInData,
  visibleText
} from "./support/city-lists.mjs";
import { createLoader, src } from "./support/load-tsx.mjs";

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

const HUB_TEXTS = [
  /^Hookah\.Main\.sections\./,
  /^Coal\.Main\.sections\./,
  /^Tobacco\.Main\.sections\./,
  /^Accessory\.Main\.faq\./
];
const NAME_FORM_KEYS = new Set(["name", "in", "into", "of"]);

const strings = (node, path = [], found = []) => {
  if (typeof node === "string") found.push([path, node]);
  else if (node && typeof node === "object")
    for (const [key, value] of Object.entries(node))
      strings(value, [...path, key], found);
  return found;
};

const isNameForm = (path) =>
  CITY_SLUGS.includes(path.at(-2)) && NAME_FORM_KEYS.has(path.at(-1));

const deliveryLinkIn = (text, locale) =>
  linksOf(text, locale).some(
    ({ href }) => href === `/${locale}/delivery-payment`
  );

// A hub is checked by its delivery sentences: those linking the delivery page.
export function hubDeliverySentences(texts, hub, locale) {
  return texts
    .filter(([key]) => hub.test(key))
    .flatMap(([, text]) =>
      sentencesOf(text).filter((sentence) => deliveryLinkIn(sentence, locale))
    );
}

const WHOLE_STRING =
  /(?:^|\.)Metadata\.|(?<![Ss]ub)(?:[Tt]itle|[Hh]eading|[Hh]1)\w*$|(?:meta|page)Description$/;

// Titles, headings and metadata are read whole, never split into sentences.
export const isWholeString = (key) => WHOLE_STRING.test(key);
export const partsOf = (key, text) =>
  isWholeString(key) ? [text] : sentencesOf(text);

test("every city with its own pages has name forms", () => {
  assert.deepEqual([...PAGE_CITY_IDS].sort(), [...CITY_SLUGS].sort());
});

test("every city name form in the messages is detected as that city only", () => {
  for (const locale of LOCALES)
    for (const [slug, forms] of Object.entries(
      messages[locale].CityDelivery.Cities
    ))
      for (const [form, value] of Object.entries(forms))
        assert.deepEqual(
          [...citiesIn(value, locale).ids],
          [slug],
          `${locale} ${slug}.${form}: ${value}`
        );
});

test("name-form keys are exempt, titles and headings are not", () => {
  assert.ok(isNameForm(["CityDelivery", "Cities", "kyiv", "in"]));
  assert.ok(isNameForm(["Hookah", "Landings", "kyiv", "name"]));
  assert.ok(!isNameForm(["Hookah", "Landings", "kyiv", "title"]));
  assert.ok(!isNameForm(["CityLandings", "coal", "Cities", "kyiv", "title"]));
  for (const locale of LOCALES) {
    const checked = strings(messages[locale])
      .filter(([path]) => !isNameForm(path))
      .map(([path]) => path.join("."));
    assert.ok(checked.includes("Hookah.Landings.kyiv.title"), locale);
    assert.ok(checked.includes("Hookah.Landings.kyiv.Metadata.title"), locale);
  }
});

const CASE_FORMS = [
  ["uk", "Рівним", ["rivne"]],
  ["uk", "Рівне", ["rivne"]],
  ["ru", "Ровным", ["rivne"]],
  ["uk", "до Сум", ["Суми"]],
  ["ru", "в Сумы", ["Сумы"]],
  ["uk", "з Ірпеня", ["Ірпінь"]],
  ["ru", "из Ирпеня", ["Ирпень"]],
  ["uk", "з Білою Церквою", ["Біла Церква"]],
  ["ru", "в Белую Церковь", ["Белая Церковь"]],
  ["uk", "по Кривому Розі", ["Кривий Ріг"]],
  ["ru", "с Кривым Рогом", ["Кривой Рог"]],
  ["uk", "Києвом і Харковом", ["kyiv", "kharkiv"]],
  ["ru", "Киевом и Харьковом", ["kyiv", "kharkiv"]],
  ["uk", "Київстар", []],
  ["ru", "Киевстар", []],
  ["uk", "Київська область", []],
  ["uk", "Рівномірно розкладіть вугілля по краю чаші", []],
  ["ru", "Равномерно разложите уголь по краю чаши", []],
  ["uk", "Рівне покриття чаші", []],
  ["ru", "Ровно столько угля, сколько нужно", []],
  ["uk", "Рівне, Київ", ["rivne", "kyiv"]],
  ["ru", "Ровно, Киев", ["rivne", "kyiv"]],
  ["uk", "Київ, Рівне", ["kyiv", "rivne"]],
  ["uk", "Рівне покриття, Київ", ["kyiv"]],
  ["uk", "Києве, Львове, Одесо", ["kyiv", "lviv", "odesa"]],
  ["uk", "Віннице, Києве!", ["vinnytsia", "kyiv"]],
  ["uk", "Рівне / Київ", ["rivne", "kyiv"]],
  ["uk", "Київ / Рівне", ["kyiv", "rivne"]],
  ["ru", "Ровно / Киев", ["rivne", "kyiv"]],
  ["ru", "Киев / Ровно", ["kyiv", "rivne"]],
  [
    "uk",
    "Харкове, Дніпре, Житомире, Полтаво",
    ["kharkiv", "dnipro", "zhytomyr", "poltava"]
  ],
  ["ru", "Ровного, Ровному, Ровном", ["rivne"]]
];

test("hand-typed case forms never repeat a form the messages carry", () => {
  assert.deepEqual(typedFormsAlreadyInData(), []);
});

// A city outside the directory may later join it and then answers to its slug.
const sameCities = (found, expected) =>
  found.length === expected.length &&
  expected.every((id) => found.includes(id) || !PAGE_CITY_IDS.includes(id)) &&
  found.every((id) => expected.includes(id) || PAGE_CITY_IDS.includes(id));

test("city case forms are detected whole and longer words are not cities", () => {
  for (const [locale, text, expected] of CASE_FORMS)
    assert.ok(
      sameCities([...citiesIn(text, locale).ids], expected),
      `${text}: ${[...citiesIn(text, locale).ids]}`
    );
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

test("sentence splitting keeps numbered branches and city abbreviations whole", () => {
  assert.deepEqual(sentencesOf("Відділення №1 м. Київ та №2 м. Львів."), [
    "Відділення №1 м. Київ та №2 м. Львів."
  ]);
  assert.deepEqual(sentencesOf("Отделение №1 г. Киев и №2 г. Львов."), [
    "Отделение №1 г. Киев и №2 г. Львов."
  ]);
  assert.deepEqual(sentencesOf("Відділення №12. Київ далі."), [
    "Відділення №12. Київ далі."
  ]);
});

test("sentence splitting keeps city abbreviations and link punctuation", () => {
  assert.deepEqual(sentencesOf("Їдемо у м. Київ, м. Львів. Далі."), [
    "Їдемо у м. Київ, м. Львів.",
    "Далі."
  ]);
  assert.deepEqual(sentencesOf("Едем в г. Киев, г. Львов. Дальше."), [
    "Едем в г. Киев, г. Львов.",
    "Дальше."
  ]);
  assert.deepEqual(sentencesOf("Вага 100 г. Нова пошта везе."), [
    "Вага 100 г.",
    "Нова пошта везе."
  ]);
  assert.deepEqual(sentencesOf("Дивіться [де? Коли!](/uk/a). Далі."), [
    "Дивіться [де? Коли!](/uk/a).",
    "Далі."
  ]);
  assert.deepEqual(sentencesOf("Смотрите [где? Когда!](/ru/a). Дальше."), [
    "Смотрите [где? Когда!](/ru/a).",
    "Дальше."
  ]);
});

test("sentence splitting never cuts after a short token or a common abbreviation", () => {
  for (const text of [
    "Нова пошта обслуговує великі міста, у т. ч. Київ і Львів.",
    "Новая почта обслуживает крупные города, в т. ч. Киев и Львов.",
    "Відправляємо кальяни, вугілля, чаші, шланги й т. д. Київ, Львів, Харків.",
    "Отправляем кальяны, уголь, чаши и т. п. Киев, Львов, Харьков.",
    "Відправляємо по Україні, напр. Київ і Львів.",
    "Відправляємо по Україні, у Київ, Львів та ін. Харків також.",
    "Склад: вул. Хрещатик, 1, Київ.",
    "Склад: ул. Крещатик, 1, Киев.",
    "Київська обл. Київ і Бровари.",
    "Магазин на просп. Перемоги, 10, Київ.",
    "Від 70 грн. Київ, Львів — 2 дні.",
    "Пакет по 5 шт. Київ, Львів."
  ])
    assert.deepEqual(sentencesOf(text), [text], text);
  assert.deepEqual(sentencesOf("Вага 100 г. Київ, Львів — 2 дні."), [
    "Вага 100 г.",
    "Київ, Львів — 2 дні."
  ]);
});

test("every real sentence is split cleanly", () => {
  for (const locale of LOCALES)
    for (const [path, text] of strings(messages[locale])) {
      const parts = sentencesOf(text);
      assert.equal(
        parts.join(" ").replace(/\s+/g, " "),
        text.replace(/\s+/g, " ")
      );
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

const HERE = {
  uk: "[тут](/uk/delivery-payment)",
  ru: "[здесь](/ru/delivery-payment)"
};
const TERMS = {
  uk: "[умови доставки](/uk/delivery-payment)",
  ru: "[условия доставки](/ru/delivery-payment)"
};

const REJECTED = [
  ["uk", "Київ, Харків, Львів, Одеса."],
  ["ru", "Киев, Харьков, Львов, Одесса."],
  ["uk", "Рівне / Київ"],
  ["ru", "Ровно / Киев"],
  ["uk", "Київ / Рівне"],
  ["ru", "Киев / Ровно"],
  ["uk", `Київ, Львів ${HERE.uk}.`],
  ["ru", `Киев, Львов ${HERE.ru}.`],
  ["uk", "Рівне, Київ."],
  ["ru", "Ровно, Киев."],
  ["uk", "Київ, Рівне."],
  ["ru", "Киев, Ровно."],
  ["uk", "Віннице, Києве!"],
  ["uk", "Київ, Львів {}."],
  ["ru", "Киев, Львов {}."],
  ["uk", "м. Київ, м. Львів, м. Харків."],
  ["ru", "г. Киев, г. Львов, г. Харьков."]
];

const ACCEPTED = [
  ["uk", "Київ і Львів — 2 дні."],
  ["ru", "Киев и Львов — 2 дня."],
  ["uk", "Доставку в Київ і Львів оплачує отримувач."],
  ["ru", "Доставку в Киев и Львов оплачивает получатель."],
  ["uk", "До Києва, Харкова й Одеси посилка їде один або два дні."],
  ["ru", "До Киева, Харькова и Одессы посылка едет один или два дня."],
  ["uk", "Київ і Львів — п'ять днів."],
  ["uk", "Київ і Львів — п’ять днів."],
  ["uk", "Київ і Львів — пʼять днів."],
  ["uk", "Київ і Львів — однією посилкою."],
  ["ru", "Киев и Львов — пять дней."],
  ["uk", "Київ, Харків {days}."],
  ["ru", "Киев, Харьков {days}."],
  [
    "uk",
    "До Харкова й Дніпра посилка їде {days}, до відділення орієнтовно {branchPrice} грн."
  ],
  [
    "uk",
    `Нова пошта привозить замовлення зі складу у Львів, Харків і Одесу, а ${TERMS.uk} описано окремо.`
  ],
  [
    "ru",
    `Новая почта привозит заказы со склада во Львов, Харьков и Одессу, а ${TERMS.ru} описаны отдельно.`
  ],
  ["uk", "Київ, Харків, Львів — Нова пошта привозить за добу."],
  ["uk", "Нова пошта доставляє замовлення в Київ, Харків, Львів, Одесу."],
  ["uk", "Нова пошта обслуговує великі міста, у т. ч. Київ і Львів."],
  ["ru", "Новая почта обслуживает крупные города, в т. ч. Киев и Львов."],
  ["uk", "Відділення №1 м. Київ та №2 м. Львів."],
  ["ru", "Отделение №1 г. Киев и №2 г. Львов."],
  ["uk", "З Києва посилка їде 1–2 дні. Київ — склад."],
  ["uk", "Рівномірно розкладіть вугілля по краю чаші."],
  ["ru", "Равномерно разложите уголь по краю чаши."],
  ["uk", "Київстар і Львів не пов'язані з доставкою."],
  ["ru", "Ровно столько угля, сколько нужно, и никакого Киева."]
];

test("the hard check rejects a sentence that names cities and states nothing", () => {
  for (const [locale, sentence] of REJECTED)
    assert.ok(bareCityList(sentence, locale), `${locale}: ${sentence}`);
});

test("the hard check lets every sentence with a word or a fact through, split or whole", () => {
  for (const [locale, sentence] of ACCEPTED) {
    assert.equal(bareCityList(sentence, locale), null, sentence);
    for (const part of sentencesOf(sentence))
      assert.equal(bareCityList(part, locale), null, part);
  }
});

test("the hard check asks for one statement, not for a number of words or cities", () => {
  assert.match(
    bareCityList("Київ, Харків, Львів, Одеса.", "uk"),
    /names 4 cities and states nothing else/
  );
  const names =
    "Київ, Харків, Львів, Одеса, Дніпро, Запоріжжя, Вінниця, Житомир, Полтава, Черкаси, Суми, Луцьк";
  for (const count of [2, 6, 12])
    assert.match(
      bareCityList(`${names.split(", ").slice(0, count).join(", ")}.`, "uk"),
      new RegExp(`names ${count} cities`)
    );
  for (const sentence of [
    "Доставляємо в Київ і Львів.",
    "З Києва до Львова — Новою поштою.",
    "У Києві й Львові доступна післяплата.",
    `Доставляємо ${names}.`
  ])
    assert.equal(bareCityList(sentence, "uk"), null, sentence);
});

const TWENTY = {
  uk: "Нова пошта привозить замовлення в Київ, Харків, Львів, Одесу, Дніпро, Запоріжжя, Вінницю, Житомир, Хмельницький, Полтаву, Черкаси, Рівне, Суми, Луцьк, Тернопіль, Ужгород, Чернігів, Миколаїв, Херсон, Чернівці.",
  ru: "Новая почта привозит заказы в Киев, Харьков, Львов, Одессу, Днепр, Запорожье, Винницу, Житомир, Хмельницкий, Полтаву, Черкассы, Ровно, Сумы, Луцк, Тернополь, Ужгород, Чернигов, Николаев, Херсон, Черновцы."
};

// [locale, sentence, container, reasons]: pass the hard check, yield one advisory.
const ADVISED = [
  [
    "uk",
    "Наші міста доставки: Київ, Львів, Харків, Одеса",
    `Умови зібрано на сторінці ${TERMS.uk}. Наші міста доставки: Київ, Львів, Харків, Одеса`,
    ["list-run"]
  ],
  [
    "ru",
    "Наши города доставки: Киев, Львов, Харьков, Одесса",
    `Условия собраны на странице ${TERMS.ru}. Наши города доставки: Киев, Львов, Харьков, Одесса`,
    ["list-run"]
  ],
  [
    "uk",
    "Наші ціни на кальяни: Київ, Львів, Харків, Одеса",
    undefined,
    ["no-fact", "list-run"]
  ],
  [
    "ru",
    "Наши цены на кальяны: Киев, Львов, Харьков, Одесса",
    undefined,
    ["no-fact", "list-run"]
  ],
  [
    "uk",
    "Карта міст доставки: Київ, Львів, Харків, Одеса",
    undefined,
    ["no-fact", "list-run"]
  ],
  [
    "ru",
    "Карта городов доставки: Киев, Львов, Харьков, Одесса",
    undefined,
    ["no-fact", "list-run"]
  ],
  [
    "uk",
    "Наші міста доставки: Київ, Львів, Харків {}",
    undefined,
    ["no-fact", "list-run"]
  ],
  [
    "ru",
    "Наши города доставки: Киев, Львов, Харьков {}",
    undefined,
    ["no-fact", "list-run"]
  ],
  [
    "uk",
    `Наші найпопулярніші міста: Київ, Львів, Харків, Одеса ${HERE.uk}.`,
    undefined,
    ["no-fact", "list-run"]
  ],
  [
    "ru",
    `Наши самые популярные города: Киев, Львов, Харьков, Одесса ${HERE.ru}.`,
    undefined,
    ["no-fact", "list-run"]
  ],
  [
    "uk",
    `Серед міст доставки — Київ, Львів, Харків, Одеса ${TERMS.uk}.`,
    undefined,
    ["list-run"]
  ],
  [
    "ru",
    `Среди городов доставки — Киев, Львов, Харьков, Одесса ${TERMS.ru}.`,
    undefined,
    ["list-run"]
  ],
  [
    "uk",
    "Київ, Львів, Харків, Одеса — наші міста [умови доставки](/uk/delivery-payment).",
    undefined,
    ["list-run"]
  ],
  [
    "uk",
    "Доставка (Київ, Львів, Харків, Одеса) [умови доставки](/uk/delivery-payment).",
    undefined,
    ["list-run"]
  ],
  [
    "uk",
    "Кальяни з доставкою в Київ, Львів, Харків, Одесу | Hookah Store",
    undefined,
    ["no-fact"]
  ],
  [
    "uk",
    "Доставляємо в Київ, Харків, Львів, Одесу.",
    undefined,
    ["no-fact", "list-run", "ratio", "thin"]
  ],
  [
    "ru",
    "Доставляем в Киев, Харьков, Львов, Одессу.",
    undefined,
    ["no-fact", "list-run", "ratio", "thin"]
  ],
  [
    "uk",
    `Доставляємо в Київ, Харків, Львів, Одесу ${HERE.uk}.`,
    undefined,
    ["no-fact", "list-run", "ratio", "thin"]
  ],
  [
    "ru",
    `Доставляем в Киев, Харьков, Львов, Одессу ${HERE.ru}.`,
    undefined,
    ["no-fact", "list-run", "ratio", "thin"]
  ],
  [
    "uk",
    "Вугілля з доставкою в Київ, Львів, Харків, Одесу",
    undefined,
    ["no-fact", "list-run", "thin"]
  ],
  [
    "ru",
    "Уголь с доставкой в Киев, Львов, Харьков, Одессу",
    undefined,
    ["no-fact", "list-run", "thin"]
  ],
  ["uk", "Доставляємо в Київ і Львів.", undefined, ["no-fact", "thin"]],
  ["ru", "Доставляем в Киев и Львов.", undefined, ["no-fact", "thin"]],
  ["uk", "З Києва до Львова — Новою поштою.", undefined, ["thin"]],
  ["ru", "Из Киева во Львов — Новой почтой.", undefined, ["thin"]],
  ["uk", "У Києві й Львові доступна післяплата.", undefined, ["thin"]],
  ["ru", "В Киеве и Львове доступна предоплата.", undefined, ["thin"]],
  [
    "uk",
    "Київ, Харків, Львів, Одеса [умови](/uk/delivery-payment).",
    undefined,
    ["list-run", "ratio", "thin"]
  ],
  [
    "uk",
    "Доставляємо у м. Київ, м. Львів, м. Харків.",
    undefined,
    ["no-fact", "list-run", "ratio", "thin"]
  ],
  [
    "uk",
    "Київ, Харків, Львів, Одеса, Дніпро, Суми — 2 дні.",
    undefined,
    ["ratio"]
  ],
  [
    "ru",
    "Киев, Харьков, Львов, Одесса, Днепр, Сумы — 2 дня.",
    undefined,
    ["ratio"]
  ],
  [
    "uk",
    "Доставка кальянів: Київ, Львів [читайте більше](/uk/delivery-payment).",
    undefined,
    ["no-fact", "thin"]
  ],
  [
    "ru",
    "Доставка кальянов: Киев, Львов [читайте больше](/ru/delivery-payment).",
    undefined,
    ["no-fact", "thin"]
  ],
  ["uk", TWENTY.uk, undefined, ["ratio"]],
  ["ru", TWENTY.ru, undefined, ["ratio"]]
];

test("every advised sentence passes the hard check and gets its advisory", () => {
  for (const [locale, sentence, container, reasons] of ADVISED) {
    assert.equal(bareCityList(sentence, locale), null, sentence);
    assert.deepEqual(
      cityListAdvisory(sentence, locale, container ?? sentence)?.reasons,
      reasons,
      `${locale}: ${sentence}`
    );
  }
});

test("twenty cities in one sentence are advised on words, never failed", () => {
  for (const locale of LOCALES) {
    assert.equal(citiesIn(TWENTY[locale], locale).count, 20);
    assert.equal(bareCityList(TWENTY[locale], locale), null);
    assert.match(
      cityListAdvisory(TWENTY[locale], locale).detail,
      /20 cities, 4 other/
    );
  }
});

test("sentences that carry a fact give no advisory", () => {
  for (const [locale, sentence] of [
    ["uk", "Київ і Львів — 2 дні."],
    ["ru", "Киев и Львов — 2 дня."],
    ["uk", "Київ, Харків, Львів — Нова пошта привозить за добу."],
    ["uk", "Рівномірно розкладіть вугілля по краю чаші."]
  ])
    assert.equal(cityListAdvisory(sentence, locale), null, sentence);
});

test("only links the storefront renders count as a marker, payment words in an anchor are not a detail", () => {
  const list = "Наші міста: Київ, Львів, Харків, Одеса";
  const reasons = (text) => cityListAdvisory(text, "uk", text).reasons;
  assert.ok(reasons(`${list} [](/uk/delivery-payment).`).includes("no-fact"));
  assert.ok(
    reasons(`${list} ![доставки](/uk/delivery-payment).`).includes("no-fact")
  );
  assert.ok(
    reasons(`${list} [доставки](https://example.com/a).`).includes("no-fact")
  );
  assert.ok(
    !reasons(`${list} [доставки](/uk/delivery-payment).`).includes("no-fact")
  );
  assert.ok(
    reasons(
      `${list} [умови доставки й оплати](/uk/delivery-payment).`
    ).includes("list-run")
  );
  assert.ok(!reasons(`${list} {days}.`).includes("no-fact"));
  assert.ok(reasons(`${list} {}.`).includes("no-fact"));
});

test("the advisory path never throws and writes one record", () => {
  const dir = mkdtempSync(join(tmpdir(), "city-list-"));
  const file = join(dir, "out.jsonl");
  const previous = process.env.SEO_ADVISORIES_FILE;
  try {
    for (const bad of [
      "",
      "[",
      "](",
      "{",
      "![](",
      "Київ",
      "\u0000",
      "Київ, ".repeat(500)
    ])
      for (const locale of LOCALES)
        assert.doesNotThrow(() => adviseCityList("x", bad, locale, bad));
    process.env.SEO_ADVISORIES_FILE = file;
    adviseCityList(
      "uk Hub.a",
      "Наші ціни на кальяни: Київ, Львів, Харків, Одеса",
      "uk"
    );
    adviseCityList("uk Hub.b", "Київ і Львів — 2 дні.", "uk");
    process.env.SEO_ADVISORIES_FILE = join(dir, "missing", "out.jsonl");
    assert.doesNotThrow(() =>
      adviseCityList(
        "uk Hub.a",
        "Наші ціни на кальяни: Київ, Львів, Харків",
        "uk"
      )
    );
    const lines = readFileSync(file, "utf8").trim().split("\n");
    assert.equal(lines.length, 1);
    const record = JSON.parse(lines[0]);
    assert.equal(record.rule, "city-list");
    assert.equal(record.where, "uk Hub.a");
    assert.match(record.detail, /no-fact, list-run; .*4 cities, 3 other words/);
  } finally {
    if (previous === undefined) delete process.env.SEO_ADVISORIES_FILE;
    else process.env.SEO_ADVISORIES_FILE = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});

const EXTRA_CITIES = {
  uk: "Суми Луцьк Тернопіль Ужгород Чернігів Миколаїв Херсон Чернівці Кременчук Бровари Ковель Дрогобич".split(
    " "
  ),
  ru: "Сумы Луцк Тернополь Ужгород Чернигов Николаев Херсон Черновцы Кременчуг Бровары Ковель Дрогобыч".split(
    " "
  )
};

for (const locale of LOCALES) {
  const texts = strings(messages[locale])
    .filter(([path]) => !isNameForm(path))
    .map(([path, text]) => [path.join("."), text]);

  test(`${locale} the hookah hub delivery paragraph takes more cities in every sentence`, () => {
    const paragraph = strings(messages[locale].Hookah.Main.sections)
      .map(([, text]) => text)
      .find((text) => deliveryLinkIn(text, locale));
    assert.ok(paragraph, "the hookah hub links the delivery page");
    for (const sentence of sentencesOf(paragraph)) {
      const tail = / та інші| и другие/;
      const at = [
        sentence.search(tail),
        sentence.search(/[.!?…]$/),
        sentence.length
      ].find((index) => index >= 0);
      for (const added of [1, 2, 3, 8]) {
        const longer = `${sentence.slice(0, at)}, ${EXTRA_CITIES[locale].slice(0, added).join(", ")}${sentence.slice(at)}`;
        assert.equal(bareCityList(longer, locale), null, longer);
        assert.doesNotThrow(() => cityListAdvisory(longer, locale, paragraph));
      }
    }
  });

  test(`no ${locale} sentence is a bare list of city names`, () => {
    for (const [key, text] of texts)
      for (const sentence of partsOf(key, text)) {
        assert.equal(
          bareCityList(sentence, locale),
          null,
          `${key}: ${sentence}`
        );
        adviseCityList(`${locale} ${key}`, sentence, locale, text);
      }
  });

  test(`each ${locale} hub keeps a delivery sentence that links the delivery page, worded differently from the other hubs`, () => {
    const seen = new Map();
    for (const hub of HUB_TEXTS) {
      const found = hubDeliverySentences(texts, hub, locale);
      assert.ok(
        found.some((sentence) => deliveryLinkIn(sentence, locale)),
        `${hub} has no delivery sentence with a link`
      );
      for (const sentence of found) {
        const wording = visibleText(sentence);
        assert.ok(
          !seen.has(wording),
          `${hub} repeats a sentence of ${seen.get(wording)}`
        );
        seen.set(wording, hub);
      }
    }
  });
}

test("titles, headings and metadata are checked whole, text is split into sentences", () => {
  for (const key of [
    "Hookah.Landings.kyiv.title",
    "Hookah.Landings.kyiv.Metadata.title",
    "Hookah.Landings.kyiv.Metadata.description",
    "Hookah.Landings.kyiv.Metadata.titleWithPrice",
    "Hookah.Main.sections.0.title",
    "Hookah.Main.heading",
    "Home.heading",
    "Hookah.Main.metaTitle",
    "Hookah.Main.metaDescription"
  ])
    assert.ok(isWholeString(key), key);
  for (const key of [
    "Hookah.Main.sections.5.paragraphs.0",
    "Hookah.Main.sections.5.subtitle",
    "Hookah.Main.faq.0.text"
  ])
    assert.ok(!isWholeString(key), key);
  const metadata =
    "Кальяни з Києва до Львова. Доставка Новою поштою за {days}.";
  assert.deepEqual(partsOf("Hookah.Metadata.description", metadata), [
    metadata
  ]);
  assert.equal(bareCityList(metadata, "uk"), null);
  assert.ok(bareCityList("Київ, Харків, Львів, Одеса", "uk"));
  assert.equal(
    partsOf("Hookah.Main.sections.0.paragraphs.0", metadata).length,
    2
  );
});

test("a sentence added to a paragraph never turns it into a failure", () => {
  const paragraph =
    "Кальяни відправляємо Новою поштою. У Києві й Львові доступна післяплата.";
  for (const sentence of sentencesOf(paragraph))
    assert.equal(bareCityList(sentence, "uk"), null, sentence);
});

test("hub wording is compared by its visible text, links must be complete", () => {
  const hub = /^Hub\./;
  const same = hubDeliverySentences(
    [
      ["Hub.a", "Посилка їде [Новою поштою](/uk/delivery-payment) додому."],
      ["Hub.b", "Посилка їде Новою [поштою](/uk/delivery-payment) додому."]
    ],
    hub,
    "uk"
  ).map(visibleText);
  assert.equal(same.length, 2);
  assert.equal(same[0], same[1]);
  for (const broken of [
    "Посилка їде Новій пошті](/uk/delivery-payment) додому.",
    "Посилка їде [](/uk/delivery-payment) додому.",
    "Посилка їде ![пошта](/uk/delivery-payment) додому."
  ])
    assert.equal(
      hubDeliverySentences([["Hub.a", broken]], hub, "uk").length,
      0,
      broken
    );
});
