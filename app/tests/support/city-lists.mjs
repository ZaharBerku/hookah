import { readFileSync } from "node:fs";

export const LOCALES = ["uk", "ru"];

const cityDelivery = Object.fromEntries(
  LOCALES.map((locale) => [
    locale,
    JSON.parse(
      readFileSync(new URL(`../../messages/${locale}.json`, import.meta.url))
    ).CityDelivery.Cities
  ])
);

// Case forms the page-city message data does not carry (instrumental, dative, ...).
const PAGE_CITY_EXTRA_FORMS = {
  uk: {
    kyiv: "Києвом",
    kharkiv: "Харкову Харковом Харкові",
    lviv: "Львів Львові Львова Львову Львовом",
    odesa: "Одесою",
    dnipro: "Дніпру Дніпром",
    zaporizhzhia: "Запоріжжю Запоріжжям",
    vinnytsia: "Вінницею",
    zhytomyr: "Житомиру Житомиром",
    khmelnytskyi: "Хмельницьким",
    poltava: "Полтавою",
    cherkasy: "Черкасам Черкасами",
    rivne: "Рівним"
  },
  ru: {
    kyiv: "Киевом",
    kharkiv: "Харькову Харьковом",
    lviv: "Львову Львовом",
    odesa: "Одессой",
    dnipro: "Днепру Днепром",
    zaporizhzhia: "Запорожью Запорожьем",
    vinnytsia: "Винницей",
    zhytomyr: "Житомиру Житомиром",
    khmelnytskyi: "Хмельницкому Хмельницким",
    poltava: "Полтавой",
    cherkasy: "Черкассам Черкассами",
    rivne: "Ровному Ровным"
  }
};

// One city per entry, case forms separated by "/".
const OTHER_CITY_FORMS = {
  uk: [
    "Чернігів/Чернігова/Чернігову/Черніговом/Чернігові",
    "Суми/Сум/Сумам/Сумами/Сумах",
    "Луцьк/Луцька/Луцьку/Луцьком",
    "Тернопіль/Тернополя/Тернополю/Тернополем/Тернополі",
    "Ужгород/Ужгорода/Ужгороду/Ужгородом/Ужгороді",
    "Івано-Франківськ/Івано-Франківська/Івано-Франківську/Івано-Франківськом",
    "Чернівці/Чернівців/Чернівцям/Чернівцями/Чернівцях",
    "Кропивницький/Кропивницького/Кропивницькому/Кропивницьким",
    "Миколаїв/Миколаєва/Миколаєву/Миколаєвом/Миколаєві",
    "Херсон/Херсона/Херсону/Херсоном/Херсоні",
    "Кременчук/Кременчука/Кременчуку/Кременчуком/Кременчуці",
    "Біла Церква/Білої Церкви/Білій Церкві/Білу Церкву/Білою Церквою",
    "Кривий Ріг/Кривого Рогу/Кривому Рогу/Кривим Рогом/Кривому Розі",
    "Маріуполь/Маріуполя/Маріуполю/Маріуполем/Маріуполі",
    "Краматорськ/Краматорська/Краматорську/Краматорськом",
    "Слов'янськ/Слов'янська/Слов'янську/Слов'янськом",
    "Кам'янське/Кам'янського/Кам'янському/Кам'янським",
    "Кам'янець-Подільський/Кам'янця-Подільського/Кам'янцю-Подільському/Кам'янцем-Подільським/Кам'янці-Подільському",
    "Мукачево/Мукачева/Мукачеву/Мукачевом/Мукачеві",
    "Бровари/Броварів/Броварам/Броварами/Броварах",
    "Ірпінь/Ірпеня/Ірпеню/Ірпенем/Ірпені",
    "Бердичів/Бердичева/Бердичеву/Бердичевом/Бердичеві",
    "Нікополь/Нікополя/Нікополю/Нікополем/Нікополі",
    "Ізмаїл/Ізмаїла/Ізмаїлу/Ізмаїлом/Ізмаїлі",
    "Ковель/Ковеля/Ковелю/Ковелем/Ковелі",
    "Дрогобич/Дрогобича/Дрогобичу/Дрогобичем/Дрогобичі",
    "Умань/Умані/Уманню"
  ],
  ru: [
    "Чернигов/Чернигова/Чернигову/Черниговом/Чернигове",
    "Сумы/Сум/Сумам/Сумами/Сумах",
    "Луцк/Луцка/Луцку/Луцком",
    "Тернополь/Тернополя/Тернополю/Тернополем/Тернополе",
    "Ужгород/Ужгорода/Ужгороду/Ужгородом/Ужгороде",
    "Ивано-Франковск/Ивано-Франковска/Ивано-Франковску/Ивано-Франковском",
    "Черновцы/Черновцов/Черновцам/Черновцами/Черновцах",
    "Кропивницкий/Кропивницкого/Кропивницкому/Кропивницким/Кропивницком",
    "Николаев/Николаева/Николаеву/Николаевом/Николаеве",
    "Херсон/Херсона/Херсону/Херсоном/Херсоне",
    "Кременчуг/Кременчуга/Кременчугу/Кременчугом/Кременчуге",
    "Белая Церковь/Белой Церкви/Белую Церковь/Белой Церковью",
    "Кривой Рог/Кривого Рога/Кривому Рогу/Кривым Рогом/Кривом Роге",
    "Мариуполь/Мариуполя/Мариуполю/Мариуполем/Мариуполе",
    "Краматорск/Краматорска/Краматорску/Краматорском",
    "Славянск/Славянска/Славянску/Славянском",
    "Каменское/Каменского/Каменскому/Каменским/Каменском",
    "Каменец-Подольский/Каменца-Подольского/Каменцу-Подольскому/Каменцем-Подольским/Каменце-Подольском",
    "Мукачево/Мукачева/Мукачеву/Мукачевом/Мукачеве",
    "Бровары/Броваров/Броварам/Броварами/Броварах",
    "Ирпень/Ирпеня/Ирпеню/Ирпенем/Ирпене",
    "Бердичев/Бердичева/Бердичеву/Бердичевом/Бердичеве",
    "Никополь/Никополя/Никополю/Никополем/Никополе",
    "Измаил/Измаила/Измаилу/Измаилом/Измаиле",
    "Ковель/Ковеля/Ковелю/Ковелем/Ковеле",
    "Дрогобыч/Дрогобыча/Дрогобычу/Дрогобычем/Дрогобыче",
    "Умань/Умани/Уманью"
  ]
};

// Forms that are also ordinary words: not a city at the start of a sentence.
const AMBIGUOUS_FORMS = new Set([
  "Рівне",
  "Рівного",
  "Рівному",
  "Рівним",
  "Ровно",
  "Ровного",
  "Ровному",
  "Ровным",
  "Ровном"
]);

const PREPOSITIONS_BEFORE_CITY = /^(?:в|у|по|на|до|з|із|во|из|с)\s+/u;

const pageCityForms = (locale, slug) => {
  const data = Object.values(cityDelivery[locale][slug]).map((value) =>
    value.replace(PREPOSITIONS_BEFORE_CITY, "")
  );
  return [
    ...new Set([...data, ...PAGE_CITY_EXTRA_FORMS[locale][slug].split(" ")])
  ];
};

const formPattern = (form) =>
  form
    .replace(/['’ʼ]/g, "'")
    .split(" ")
    .map((word) => word.replaceAll("'", "['’ʼ]"))
    .join("\\s+");

const compile = (id, cityForms) => ({
  id,
  pattern: new RegExp(
    `(?<![\\p{L}\\p{M}])(?:${[...cityForms]
      .sort((a, b) => b.length - a.length)
      .map(formPattern)
      .join("|")})(?![\\p{L}\\p{M}])`,
    "gu"
  )
});

export const PAGE_CITY_IDS = Object.keys(cityDelivery.uk);

const CITY_ENTRIES = Object.fromEntries(
  LOCALES.map((locale) => [
    locale,
    [
      ...PAGE_CITY_IDS.map((slug) =>
        compile(slug, pageCityForms(locale, slug))
      ),
      ...OTHER_CITY_FORMS[locale].map((line) =>
        compile(line.split("/")[0], line.split("/"))
      )
    ]
  ])
);

export const MIN_CONTENT_WORDS = 3;
export const CITIES_PER_CONTENT_WORD = 2;

const words = (list) => new Set(list.split(" "));

export const FUNCTION_WORDS = {
  uk: words(
    "в у на до з із зі від по за для при про під над між через без біля коло перед після навколо замість крім серед й і та а але або чи ні що як м г"
  ),
  ru: words(
    "в во на до из с со от по за для при про под над между через без около перед после вокруг вместо кроме среди и а но или либо ни что как к ко о об м г"
  )
};

const GENERIC_ANCHOR_WORDS = {
  uk: words(
    "тут сюди посилання посиланням детальніше докладніше більше далі натисніть перейдіть дивіться читайте"
  ),
  ru: words(
    "здесь сюда ссылка ссылке ссылку ссылкой подробнее детальнее больше далее нажмите перейдите смотрите читайте"
  )
};

const NUMBER_WORDS = {
  uk: words(
    "один одна одне одного одному одним однієї одну одній одні одних два дві двох двом двома три трьох трьом трьома чотири чотирьох чотирьом чотирма п'ять п'яти п'ятьох п'ятьма шість шести шістьох шістьма сім семи сімох сімома вісім восьми вісьмох вісьмома дев'ять дев'яти дев'ятьох дев'ятьма десять десяти десятьох десятьма"
  ),
  ru: words(
    "один одна одно одного одному одним одной одну одни одних два две двух двум двумя три трёх трех трём трем тремя четыре четырёх четырех четырём четырем четырьмя пять пяти пятью шесть шести шестью семь семи семью восемь восьми восемью девять девяти девятью десять десяти десятью"
  )
};

// Delivery detail: carrier, term, price, payment, courier, branch or locker.
const DELIVERY_DETAIL = {
  uk: /(?<!\p{L})(?:нов\p{L}*\s+пошт\p{L}*|укрпошт\p{L}*|justin|meest|день|дні|днів|дня|дням|днями|дню|доба|доби|добу|добі|добою|годин\p{L}*|тижд\p{L}*|термін\p{L}*|завтра|післязавтра|грн|гривн\p{L}*|цін(?:а|и|і|у|ою)|вартіст\p{L}*|коштує|стоїть|тариф\p{L}*|безкоштовн\p{L}*|оплат\p{L}*|передоплат\p{L}*|післяплат\p{L}*|накладен\p{L}*|платіж\p{L}*|картк\p{L}*|рахунок|кур['’ʼ]єр\p{L}*|відділен\p{L}*|поштомат\p{L}*)(?!\p{L})/iu,
  ru: /(?<!\p{L})(?:нов\p{L}*\s+почт\p{L}*|укрпочт\p{L}*|justin|meest|день|дни|дней|дня|дням|днями|дню|сутки|суток|суткам|сутках|час|часа|часов|недел\p{L}*|срок\p{L}*|завтра|послезавтра|грн|гривн\p{L}*|цен(?:а|ы|у|е|ой)|стоимост\p{L}*|стоит|тариф\p{L}*|бесплатн\p{L}*|оплат\p{L}*|предоплат\p{L}*|наложенн\p{L}*|платеж\p{L}*|платёж\p{L}*|карт(?:а|ы|е|у|ой)|карточк\p{L}*|счёт|счет\p{L}*|курьер\p{L}*|отделен\p{L}*|почтомат\p{L}*)(?!\p{L})/iu
};

// Phrases that introduce a list of places.
const LIST_INTRO = {
  uk: /(?:зокрема|наприклад|а\s+саме|серед\s+(?:них|міст)|(?:в|у)\s+тому\s+числі|такі(?:\s+міста)?|міст[оаи]?(?:\s+доставки)?|містах|містам|географія|перелік|список|ось|включно|як-от)$/iu,
  ru: /(?:в\s+частности|например|а\s+именно|среди(?:\s+них|\s+городов)?|в\s+том\s+числе|такие(?:\s+города)?|город(?:а|ов|ах|ам)?(?:\s+доставки)?|география|перечень|список|вот|включая|как-то)$/iu
};

const LINK = /\[([^\]]*)\]\(([^)]*)\)/g;
const TOKEN = /\{[^}]*\}|\d[\d.,]*|[\p{L}\p{M}][\p{L}\p{M}'’ʼ-]*/gu;
const FACT_TOKEN = /^(?:\{[^}]*\}|\d)/u;
const SENTENCE_BREAK = /(?<=[.!?…]["»”’)]*)\s+(?=[\p{Lu}\d«"“„([{])/gu;
const ABBREVIATION_END = /(?<![\p{L}\d])(?<!\d\s)[мг]\.$/u;
const RUN_GAP_WORDS = new Set(["також", "также"]);

export function sentencesOf(text) {
  const masked = text.replace(LINK, (link) =>
    link.replace(/[.!?…]/g, "\uE001")
  );
  const parts = [];
  let start = 0;
  for (const match of masked.matchAll(SENTENCE_BREAK)) {
    if (ABBREVIATION_END.test(masked.slice(0, match.index))) continue;
    parts.push(text.slice(start, match.index));
    start = match.index + match[0].length;
  }
  parts.push(text.slice(start));
  return parts;
}

export function visibleText(text) {
  return text.replace(LINK, "$1").replace(/\s+/g, " ").trim();
}

export function linksOf(text) {
  return [...text.matchAll(LINK)].map(([, label, href]) => ({ label, href }));
}

const wordsOf = (text) => [...text.matchAll(TOKEN)];

export function isGenericAnchor(label, locale) {
  return wordsOf(label).every(
    ([word]) =>
      GENERIC_ANCHOR_WORDS[locale].has(word.toLowerCase()) ||
      FUNCTION_WORDS[locale].has(word.toLowerCase())
  );
}

const isNumberWord = (word, locale) =>
  word
    .toLowerCase()
    .split("-")
    .some((part) => NUMBER_WORDS[locale].has(part));

// Link anchors stay as text, generic ones ("here", "details") are dropped.
export function flatten(text, locale) {
  const anchors = [];
  let flat = "";
  let last = 0;
  for (const match of text.matchAll(LINK)) {
    flat += text.slice(last, match.index);
    last = match.index + match[0].length;
    if (isGenericAnchor(match[1], locale)) continue;
    anchors.push([flat.length, flat.length + match[1].length]);
    flat += match[1];
  }
  flat += text.slice(last);
  return { text: flat, anchors, informativeLinks: anchors.length };
}

export function hasFact(text, locale) {
  return wordsOf(text).some(
    ([word]) => FACT_TOKEN.test(word) || isNumberWord(word, locale)
  );
}

export function citiesIn(text, locale) {
  const ids = new Set();
  const spans = [];
  for (const { id, pattern } of CITY_ENTRIES[locale])
    for (const match of text.matchAll(pattern)) {
      const alone = text.trim() === match[0];
      if (AMBIGUOUS_FORMS.has(match[0]) && match.index === 0 && !alone)
        continue;
      ids.add(id);
      spans.push([match.index, match.index + match[0].length]);
    }
  return { ids, count: ids.size, spans };
}

export function contentWords(text, locale, spans) {
  return wordsOf(text).filter(
    ({ 0: word, index }) =>
      !spans.some(([from, to]) => index < to && index + word.length > from) &&
      !FUNCTION_WORDS[locale].has(word.toLowerCase())
  );
}

const isRunGap = (gap, locale) =>
  gap.length > 0 &&
  /^[\p{L}\s,;.-]*$/u.test(gap) &&
  wordsOf(gap).every(
    ([word]) =>
      FUNCTION_WORDS[locale].has(word.toLowerCase()) ||
      RUN_GAP_WORDS.has(word.toLowerCase())
  );

const functionWordsAt = (locale, anchor) =>
  new RegExp(
    anchor === "end"
      ? `(?:(?<!\\p{L})(?:${[...FUNCTION_WORDS[locale]].join("|")})\\.?\\s*)+$`
      : `^\\s*(?:(?:${[...FUNCTION_WORDS[locale]].join("|")})(?!\\p{L})\\.?\\s*)+`,
    "iu"
  );
const TRAILING_FUNCTION_WORDS = Object.fromEntries(
  LOCALES.map((locale) => [locale, functionWordsAt(locale, "end")])
);

const outside = (position, ranges) =>
  !ranges.some(([from, to]) => position >= from && position < to);

// Splits the sentence into the cities that form one list at its end (or
// start) and the rest; null when it does not begin or end with such a list.
export function cityRun(text, locale, spans, anchors, side) {
  const sorted = [...spans].sort((a, b) => a[0] - b[0]);
  if (sorted.length < 2) return null;
  const gap = (from, to) => isRunGap(text.slice(from, to), locale);
  if (side === "end") {
    const tail = [...text.slice(sorted.at(-1)[1]).matchAll(/[^]/g)]
      .filter(({ index }) => outside(sorted.at(-1)[1] + index, anchors))
      .map(([char]) => char)
      .join("");
    if (!/^[\s.!?…)»"”]*$/.test(tail)) return null;
    let first = sorted.length - 1;
    while (first > 0 && gap(sorted[first - 1][1], sorted[first][0])) first -= 1;
    return sorted.length - first >= 2
      ? { before: text.slice(0, sorted[first][0]), after: "" }
      : null;
  }
  const head = text
    .slice(0, sorted[0][0])
    .replace(functionWordsAt(locale, "start"), "")
    .trim();
  if (head) return null;
  let last = 0;
  while (last < sorted.length - 1 && gap(sorted[last][1], sorted[last + 1][0]))
    last += 1;
  return last >= 1 ? { before: "", after: text.slice(sorted[last][1]) } : null;
}

export function introducesList(before, locale) {
  const lead = before.replace(TRAILING_FUNCTION_WORDS[locale], "").trimEnd();
  return (
    /[:—–(]$|\s-$/.test(lead) ||
    LIST_INTRO[locale].test(lead.replace(/[,\s]+$/, ""))
  );
}

const labelsList = (after) => /^\s*[:—–]|^\s*-\s/.test(after);

export function bareCityListReason(sentence, locale, container = sentence) {
  const { text, anchors, informativeLinks } = flatten(sentence, locale);
  const { count, spans } = citiesIn(text, locale);
  if (count < 2) return null;
  if (hasFact(text, locale)) return null;
  const detail = DELIVERY_DETAIL[locale].test(text);
  const around = flatten(container, locale);
  if (
    !detail &&
    !informativeLinks &&
    !around.informativeLinks &&
    !hasFact(around.text, locale)
  )
    return `names ${count} cities with no number, {placeholder}, informative link or delivery detail`;
  const found = contentWords(text, locale, spans).length;
  if (found < MIN_CONTENT_WORDS)
    return `names ${count} cities with ${found} other word${found === 1 ? "" : "s"} (needs ${MIN_CONTENT_WORDS})`;
  if (detail) return null;
  const end = cityRun(text, locale, spans, anchors, "end");
  if (end && introducesList(end.before, locale))
    return `ends in a list of cities after a list introduction, with no delivery detail`;
  const start = cityRun(text, locale, spans, anchors, "start");
  if (start && labelsList(start.after))
    return `starts with a list of cities that is only labelled, with no delivery detail`;
  return null;
}

// Advisory only: many cities around few words is worth a second look, never a failure.
export function cityListRatio(sentence, locale) {
  const { text } = flatten(sentence, locale);
  const { count, spans } = citiesIn(text, locale);
  if (count < 2 || hasFact(text, locale)) return null;
  const words = contentWords(text, locale, spans).length;
  const needed = Math.ceil(count / CITIES_PER_CONTENT_WORD);
  return words < needed ? { cities: count, words, needed } : null;
}
