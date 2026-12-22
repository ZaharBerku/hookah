import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { advise } from "./support/advisories.mjs";
import {
  LOCALES,
  PAGE_CITY_IDS,
  bareCityListReason,
  citiesIn,
  cityListRatio,
  linksOf,
  sentencesOf,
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
  linksOf(text).some(({ href }) => href === `/${locale}/delivery-payment`);

// A hub is checked by its delivery sentences: those linking the delivery page
// or naming several cities.
export function hubDeliverySentences(texts, hub, locale) {
  return texts
    .filter(([key]) => hub.test(key))
    .flatMap(([, text]) =>
      sentencesOf(text).filter(
        (sentence) =>
          deliveryLinkIn(sentence, locale) ||
          citiesIn(visibleText(sentence), locale).count > 1
      )
    );
}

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
  ["ru", "Ровно столько угля, сколько нужно", []]
];

test("city case forms are detected whole and longer words are not cities", () => {
  for (const [locale, text, expected] of CASE_FORMS)
    assert.deepEqual([...citiesIn(text, locale).ids], expected, text);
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

// [locale, sentence, container]: the container is the whole string the sentence sits in.
const REJECTED = [
  ["uk", "Доставляємо в Київ, Харків, Львів, Одесу."],
  ["ru", "Доставляем в Киев, Харьков, Львов, Одессу."],
  ["uk", `Доставляємо в Київ, Харків, Львів, Одесу ${HERE.uk}.`],
  ["ru", `Доставляем в Киев, Харьков, Львов, Одессу ${HERE.ru}.`],
  // Titles and headings.
  ["uk", "Вугілля з доставкою в Київ, Львів, Харків, Одесу"],
  ["ru", "Уголь с доставкой в Киев, Львов, Харьков, Одессу"],
  ["uk", "Кальяни з доставкою в Київ, Львів, Харків, Одесу | Hookah Store"],
  // A link elsewhere in the paragraph does not rescue a bare list.
  [
    "uk",
    "Наші міста доставки: Київ, Львів, Харків, Одеса",
    `Умови зібрано на сторінці ${TERMS.uk}. Наші міста доставки: Київ, Львів, Харків, Одеса`
  ],
  [
    "ru",
    "Наши города доставки: Киев, Львов, Харьков, Одесса",
    `Условия собраны на странице ${TERMS.ru}. Наши города доставки: Киев, Львов, Харьков, Одесса`
  ],
  [
    "ru",
    `Наши самые популярные города: Киев, Львов, Харьков, Одесса ${HERE.ru}.`
  ],
  ["uk", `Наші найпопулярніші міста: Київ, Львів, Харків, Одеса ${HERE.uk}.`],
  ["uk", `Серед міст доставки — Київ, Львів, Харків, Одеса ${TERMS.uk}.`],
  ["ru", `Среди городов доставки — Киев, Львов, Харьков, Одесса ${TERMS.ru}.`],
  [
    "uk",
    `Ми працюємо, зокрема, з такими містами: Київ, Львів, Харків, Одеса ${TERMS.uk}.`
  ],
  [
    "uk",
    "Київ, Львів, Харків, Одеса — наші міста [умови доставки](/uk/delivery-payment)."
  ],
  [
    "ru",
    "Киев, Львов, Харьков, Одесса — наши города [условия доставки](/ru/delivery-payment)."
  ],
  [
    "uk",
    "Доставка (Київ, Львів, Харків, Одеса) [умови доставки](/uk/delivery-payment)."
  ],
  ["uk", "Київ, Харків, Львів, Одеса [умови](/uk/delivery-payment)."],
  ["ru", "Киев, Харьков, Львов, Одесса [условия](/ru/delivery-payment)."],
  // City abbreviations do not split a list into fragments.
  ["uk", "Доставляємо у м. Київ, м. Львів, м. Харків."],
  ["ru", "Доставляем в г. Киев, г. Львов, г. Харьков."]
];

const ACCEPTED = [
  ["uk", "Київ і Львів — 2 дні."],
  ["ru", "Киев и Львов — 2 дня."],
  ["uk", "До Києва, Харкова й Одеси посилка їде один або два дні."],
  ["ru", "До Киева, Харькова и Одессы посылка едет один или два дня."],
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
  ["uk", "З Києва посилка їде 1–2 дні. Київ — склад."],
  ["uk", "Рівномірно розкладіть вугілля по краю чаші."],
  ["ru", "Равномерно разложите уголь по краю чаши."],
  ["uk", "Київстар і Львів не пов'язані з доставкою."],
  ["ru", "Ровно столько угля, сколько нужно, и никакого Киева."]
];

test("the bare-list check rejects name lists", () => {
  for (const [locale, sentence, container] of REJECTED)
    assert.ok(
      bareCityListReason(sentence, locale, container ?? sentence),
      `${locale}: ${sentence}`
    );
});

test("the bare-list check accepts sentences that carry facts", () => {
  for (const [locale, sentence, container] of ACCEPTED)
    assert.equal(
      bareCityListReason(sentence, locale, container ?? sentence),
      null,
      sentence
    );
});

test("each rule names its own reason", () => {
  const reason = (locale, sentence, container) =>
    bareCityListReason(sentence, locale, container ?? sentence);
  assert.match(
    reason("uk", "Доставляємо в Київ, Харків, Львів, Одесу."),
    /no number/
  );
  assert.match(
    reason("uk", `Київ, Харків, Львів, Одеса [умови](/uk/delivery-payment).`),
    /1 other word \(needs 3\)/
  );
  assert.match(
    reason(
      "ru",
      `Среди городов доставки — Киев, Львов, Харьков, Одесса ${TERMS.ru}.`
    ),
    /ends in a list/
  );
  assert.match(
    reason("uk", `Київ, Львів, Харків, Одеса — наші міста ${TERMS.uk}.`),
    /starts with a list/
  );
});

test("a sentence with a number or a placeholder needs only one more word", () => {
  assert.equal(
    bareCityListReason("Київ, Львів, Харків, Одеса — 2 дні.", "uk"),
    null
  );
  assert.match(
    bareCityListReason("Київ, Львів, Харків, Одеса.", "uk", "1–2 дні"),
    /with 0 other words \(needs 3\)/
  );
});

const EXTRA_CITIES = {
  uk: [
    "Суми",
    "Луцьк",
    "Тернопіль",
    "Ужгород",
    "Чернігів",
    "Миколаїв",
    "Херсон",
    "Чернівці"
  ],
  ru: [
    "Сумы",
    "Луцк",
    "Тернополь",
    "Ужгород",
    "Чернигов",
    "Николаев",
    "Херсон",
    "Черновцы"
  ]
};

const LONG_LIST =
  "Харків, Львів, Одесу, Дніпро, Запоріжжя, Вінницю, Житомир, Хмельницький, Полтаву, Черкаси, Рівне";

test("the word-to-city ratio is advisory: a long informative list passes", () => {
  const sentence = `Нова пошта привозить замовлення з Києва в ${LONG_LIST}.`;
  assert.equal(bareCityListReason(sentence, "uk", TERMS.uk), null);
  assert.deepEqual(cityListRatio(sentence, "uk"), {
    cities: 12,
    words: 4,
    needed: 6
  });
  assert.equal(
    cityListRatio(
      `${sentence.slice(0, -1)}, а пачки приймають відділення й поштомати.`,
      "uk"
    ),
    null
  );
  assert.equal(
    cityListRatio("Київ, Львів, Харків, Одеса — 2 дні.", "uk"),
    null
  );
});

for (const locale of LOCALES) {
  const texts = strings(messages[locale])
    .filter(([path]) => !isNameForm(path))
    .map(([path, text]) => [path.join("."), text]);

  test(`${locale} hub sentence stays valid as cities are added, the ratio is advisory`, () => {
    const paragraph = strings(messages[locale].Hookah.Main.sections)
      .map(([, text]) => text)
      .find((text) => citiesIn(visibleText(text), locale).count >= 12);
    assert.ok(paragraph, "hookah hub lists the cities in one paragraph");
    const hub = sentencesOf(paragraph).find(
      (sentence) => citiesIn(visibleText(sentence), locale).count >= 12
    );
    assert.equal(bareCityListReason(hub, locale, paragraph), null, hub);
    const base = citiesIn(visibleText(hub), locale).count;
    const tail = / та інші| и другие/;
    for (const added of [1, 2, 3, 8]) {
      const longer = hub.replace(
        tail,
        `, ${EXTRA_CITIES[locale].slice(0, added).join(", ")}${hub.match(tail)[0]}`
      );
      assert.equal(citiesIn(visibleText(longer), locale).count, base + added);
      assert.equal(bareCityListReason(longer, locale, paragraph), null, longer);
      if (added === 8)
        assert.ok(cityListRatio(longer, locale), "ratio advisory expected");
    }
    const names = Object.values(messages[locale].CityDelivery.Cities)
      .map(({ name }) => name)
      .join(", ");
    assert.ok(bareCityListReason(`${names}.`, locale, paragraph));
  });

  test(`no ${locale} sentence is a bare list of city names`, () => {
    for (const [key, text] of texts)
      for (const sentence of sentencesOf(text)) {
        assert.equal(
          bareCityListReason(sentence, locale, text),
          null,
          `${key}: ${sentence}`
        );
        const ratio = cityListRatio(sentence, locale);
        if (ratio)
          advise(
            "city-list",
            `${locale} ${key}`,
            `${visibleText(sentence)}; ${ratio.cities} cities, ${ratio.words} other words (about ${ratio.needed} suggested)`
          );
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
  assert.equal(
    hubDeliverySentences(
      [["Hub.a", "Посилка їде Новій пошті](/uk/delivery-payment) додому."]],
      hub,
      "uk"
    ).length,
    0
  );
});
