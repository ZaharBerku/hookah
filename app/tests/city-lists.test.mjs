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
  ["ru", "Ровно столько угля, сколько нужно", []],
  ["uk", "Рівне, Київ", ["rivne", "kyiv"]],
  ["ru", "Ровно, Киев", ["rivne", "kyiv"]],
  ["uk", "Київ, Рівне", ["kyiv", "rivne"]],
  ["uk", "Рівне покриття, Київ", ["kyiv"]],
  ["uk", "Києве, Львове, Одесо", ["kyiv", "lviv", "odesa"]],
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

test("city case forms are detected whole and longer words are not cities", () => {
  for (const [locale, text, expected] of CASE_FORMS)
    assert.deepEqual(
      [...citiesIn(text, locale).ids].sort(),
      [...expected].sort(),
      text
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
  ["uk", "Доставляємо в Київ, Харків, Львів, Одесу."],
  ["ru", "Доставляем в Киев, Харьков, Львов, Одессу."],
  ["uk", `Доставляємо в Київ, Харків, Львів, Одесу ${HERE.uk}.`],
  ["ru", `Доставляем в Киев, Харьков, Львов, Одессу ${HERE.ru}.`],
  ["uk", "Рівне, Київ."],
  ["ru", "Ровно, Киев."],
  ["uk", "Київ, Рівне."],
  ["ru", "Киев, Ровно."],
  ["uk", "Вугілля з доставкою в Київ, Львів, Харків, Одесу"],
  ["ru", "Уголь с доставкой в Киев, Львов, Харьков, Одессу"],
  ["uk", "Київ, Харків, Львів, Одеса [умови](/uk/delivery-payment)."],
  ["ru", "Киев, Харьков, Львов, Одесса [условия](/ru/delivery-payment)."],
  ["uk", "Доставляємо у м. Київ, м. Львів, м. Харків."],
  ["ru", "Доставляем в г. Киев, г. Львов, г. Харьков."],
  ["uk", "Київ, Львів {}."],
  ["ru", "Киев, Львов {}."]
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
  ["uk", "Відділення №1 м. Київ та №2 м. Львів."],
  ["ru", "Отделение №1 г. Киев и №2 г. Львов."],
  ["uk", "З Києва посилка їде 1–2 дні. Київ — склад."],
  ["uk", "Рівномірно розкладіть вугілля по краю чаші."],
  ["ru", "Равномерно разложите уголь по краю чаши."],
  ["uk", "Київстар і Львів не пов'язані з доставкою."],
  ["ru", "Ровно столько угля, сколько нужно, и никакого Киева."]
];

test("the hard check rejects a bare list of cities", () => {
  for (const [locale, sentence] of REJECTED)
    assert.ok(bareCityList(sentence, locale), `${locale}: ${sentence}`);
});

test("the hard check lets every sentence with a fact or enough words through", () => {
  for (const [locale, sentence] of ACCEPTED)
    assert.equal(bareCityList(sentence, locale), null, sentence);
});

test("the hard check counts words, not cities", () => {
  assert.match(
    bareCityList("Доставляємо в Київ, Харків, Львів, Одесу.", "uk"),
    /names 4 cities with 1 other word \(needs 3\)/
  );
  const names = [
    "Київ",
    "Харків",
    "Львів",
    "Одеса",
    "Дніпро",
    "Запоріжжя",
    "Вінниця",
    "Житомир",
    "Полтава",
    "Черкаси",
    "Суми",
    "Луцьк"
  ];
  for (const count of [2, 6, 12])
    assert.match(
      bareCityList(`Доставляємо ${names.slice(0, count).join(", ")}.`, "uk"),
      new RegExp(`names ${count} cities`)
    );
  assert.equal(
    bareCityList(
      `Нова пошта привозить замовлення зі складу у ${names.join(", ")}.`,
      "uk"
    ),
    null
  );
});

const CITY_NAMES = (locale) =>
  Object.values(messages[locale].CityDelivery.Cities).map(({ name }) => name);

const TWENTY = {
  uk: [
    ...CITY_NAMES("uk"),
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
    ...CITY_NAMES("ru"),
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
    `Наши самые популярные города: Киев, Львов, Харьков, Одесса [тут](/ru/delivery-payment).`,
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
    `Нова пошта привозить замовлення в ${TWENTY.uk.join(", ")}.`,
    undefined,
    ["ratio"]
  ],
  [
    "ru",
    `Новая почта привозит заказы в ${TWENTY.ru.join(", ")}.`,
    undefined,
    ["ratio"]
  ]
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
    assert.equal(TWENTY[locale].length, 20);
    const sentence = ADVISED.find(
      ([l, text]) => l === locale && text.includes(TWENTY[locale][19])
    )[1];
    assert.equal(citiesIn(sentence, locale).count, 20);
    assert.match(
      cityListAdvisory(sentence, locale).detail,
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

  test(`${locale} the hookah hub delivery sentence takes more cities`, () => {
    const paragraph = strings(messages[locale].Hookah.Main.sections)
      .map(([, text]) => text)
      .find((text) => deliveryLinkIn(text, locale));
    assert.ok(paragraph, "the hookah hub links the delivery page");
    for (const hub of sentencesOf(paragraph).filter(
      (sentence) => citiesIn(visibleText(sentence), locale).count > 1
    )) {
      const { ids } = citiesIn(visibleText(hub), locale);
      const fresh = EXTRA_CITIES[locale].filter(
        (city) => ![...citiesIn(city, locale).ids].some((id) => ids.has(id))
      );
      const tail = / та інші| и другие/;
      const at = [hub.search(tail), hub.search(/[.!?…]$/), hub.length].find(
        (index) => index >= 0
      );
      for (const added of [1, 2, 3, 8]) {
        const longer = `${hub.slice(0, at)}, ${fresh.slice(0, added).join(", ")}${hub.slice(at)}`;
        assert.equal(
          citiesIn(visibleText(longer), locale).count,
          ids.size + added
        );
        assert.equal(bareCityList(longer, locale), null, longer);
      }
    }
  });

  test(`no ${locale} sentence is a bare list of city names`, () => {
    for (const [key, text] of texts)
      for (const sentence of sentencesOf(text)) {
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
