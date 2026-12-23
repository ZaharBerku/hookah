import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { advise } from "./advisories.mjs";
import { createLoader, src } from "./load-tsx.mjs";

const { parseFaqText } = createLoader({})(resolve(src, "utils/faqText.ts"));

export const LOCALES = ["uk", "ru"];

const cityDelivery = Object.fromEntries(
  LOCALES.map((locale) => [
    locale,
    JSON.parse(
      readFileSync(new URL(`../../messages/${locale}.json`, import.meta.url))
    ).CityDelivery.Cities
  ])
);

// Case forms the page-city message data lacks (it carries name, in, into and of).
const PAGE_CITY_EXTRA_FORMS = {
  uk: {
    kyiv: "Києвом Києве",
    kharkiv: "Харкову Харковом Харкове",
    lviv: "Львову Львовом Львове",
    odesa: "Одесою Одесо",
    dnipro: "Дніпру Дніпром Дніпре",
    zaporizhzhia: "Запоріжжю Запоріжжям",
    vinnytsia: "Вінницею Віннице",
    zhytomyr: "Житомиру Житомиром Житомире",
    khmelnytskyi: "Хмельницьким",
    poltava: "Полтавою Полтаво",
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
    rivne: "Ровного Ровному Ровным Ровном"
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

const LOWERCASE_SUMY = new Set(["суми", "сумы", "сум", "сумам", "сумами", "сумах"]);

const PREPOSITIONS_BEFORE_CITY = /^(?:в|у|по|на|до|з|із|во|из|с)\s+/u;

const dataForms = (locale, slug) =>
  Object.values(cityDelivery[locale][slug]).map((value) =>
    value.replace(PREPOSITIONS_BEFORE_CITY, "")
  );

const extraForms = (locale, slug) =>
  (PAGE_CITY_EXTRA_FORMS[locale][slug] ?? "").split(" ").filter(Boolean);

export const pageCityForms = (locale, slug) => [
  ...new Set([...dataForms(locale, slug), ...extraForms(locale, slug)])
];

export const typedFormsAlreadyInData = () =>
  LOCALES.flatMap((locale) =>
    Object.keys(PAGE_CITY_EXTRA_FORMS[locale]).flatMap((slug) =>
      extraForms(locale, slug)
        .filter((form) => dataForms(locale, slug).includes(form))
        .map((form) => `${locale} ${slug} ${form}`)
    )
  );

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
    "giu"
  )
});

export const PAGE_CITY_IDS = Object.keys(cityDelivery.uk);

const CITY_ENTRIES = Object.fromEntries(
  LOCALES.map((locale) => {
    const pageForms = new Set(
      PAGE_CITY_IDS.flatMap((slug) => pageCityForms(locale, slug))
    );
    return [
      locale,
      [
        ...PAGE_CITY_IDS.map((slug) =>
          compile(slug, pageCityForms(locale, slug))
        ),
        ...OTHER_CITY_FORMS[locale]
          .map((line) => line.split("/"))
          .filter((forms) => !forms.some((form) => pageForms.has(form)))
          .map((forms) => compile(forms[0], forms))
      ]
    ];
  })
);

const words = (list) => new Set(list.split(" "));

// Only words that can never be a predicate, an answer or a comparison.
const FUNCTION_WORDS = {
  uk: words("в у на до з із зі від по для при про й і та а але або чи ж би"),
  ru: words(
    "в во на до из с со от по для при про и а но или либо к ко о об ж же бы"
  )
};

const CITY_ABBREVIATIONS = words("м г");

const RUN_WORDS = Object.fromEntries(
  LOCALES.map((locale) => [
    locale,
    new Set([
      ...FUNCTION_WORDS[locale],
      ...CITY_ABBREVIATIONS,
      "місто",
      "город"
    ])
  ])
);

// The only anchors the hard check ignores; wider wording stays advisory.
const HARD_GENERIC_ANCHOR_WORDS = words(
  "тут сюди посилання посиланням здесь сюда ссылка ссылке"
);

const GENERIC_ANCHOR_WORDS = words(
  "тут сюди посилання посиланням детальніше докладніше більше далі натисніть перейдіть дивіться читайте больше здесь сюда ссылка ссылке ссылку ссылкой подробнее детальнее далее нажмите перейдите смотрите"
);

const NUMBER_WORDS = {
  uk: words(
    "один одна одне одного одному одним однією однієї одну одній одні одних два дві двох двом двома три трьох трьом трьома чотири чотирьох чотирьом чотирма п'ять п'яти п'ятьох п'ятьма шість шести шістьох шістьма сім семи сімох сімома вісім восьми вісьмох вісьмома дев'ять дев'яти дев'ятьох дев'ятьма десять десяти десятьох десятьма"
  ),
  ru: words(
    "один одна одно одного одному одним одной одну одни одних два две двух двум двумя три трёх трех трём трем тремя четыре четырёх четырех четырём четырем четырьмя пять пяти пятью шесть шести шестью семь семи семью восемь восьми восемью девять девяти девятью десять десяти десятью"
  )
};

// Delivery detail: carrier, term, price figure, payment, courier, branch or locker.
const DELIVERY_DETAIL = {
  uk: /(?<!\p{L})(?:нов\p{L}*\s+пошт\p{L}*|укрпошт\p{L}*|justin|meest|день|дні|днів|дня|дням|днями|дню|доба|доби|добу|добі|добою|годин\p{L}*|тижд\p{L}*|термін\p{L}*|завтра|післязавтра|грн|гривн\p{L}*|коштує|стоїть|безкоштовн\p{L}*|оплат\p{L}*|передоплат\p{L}*|післяплат\p{L}*|накладен\p{L}*|платіж\p{L}*|рахунок|кур['’ʼ]єр\p{L}*|відділен\p{L}*|поштомат\p{L}*)(?!\p{L})/iu,
  ru: /(?<!\p{L})(?:нов\p{L}*\s+почт\p{L}*|укрпочт\p{L}*|justin|meest|день|дни|дней|дня|дням|днями|дню|сутки|суток|суткам|сутках|час|часа|часов|недел\p{L}*|срок\p{L}*|завтра|послезавтра|грн|гривн\p{L}*|стоит|бесплатн\p{L}*|оплат\p{L}*|предоплат\p{L}*|наложенн\p{L}*|платеж\p{L}*|платёж\p{L}*|счёт|счет\p{L}*|курьер\p{L}*|отделен\p{L}*|почтомат\p{L}*)(?!\p{L})/iu
};

const SENTENCE_BREAK = /(?<=[.!?…]["»”’)]*)\s+(?=[\p{Lu}\d«"“„([{])/gu;
const LINK_SHAPE = /(?<!!)\[[^\]\n]+\]\([^)\n]*\)/g;
const TOKEN = /\{\s*[^}\s][^}]*\}|\d[\d.,]*|[\p{L}\p{M}][\p{L}\p{M}'’ʼ]*/gu;
const FACT_TOKEN = /^[{\d]/u;
const LAST_WORD = /(?<![\p{L}\p{M}])([\p{L}\p{M}]+)\.$/u;
const ABBREVIATIONS = words(
  "напр грн шт вул ул обл просп ін др тис тыс руб коп"
);
const NUMBERED_END = /№\s*\d+[.!?…]*$/u;
const RUN_GAP_WORDS = new Set(["також", "также"]);

// One- and two-letter tokens and listed abbreviations never end a sentence,
// except a unit right after a number.
function endsWithAbbreviation(before) {
  const last = before.match(LAST_WORD);
  if (!last) return false;
  if (ABBREVIATIONS.has(last[1].toLowerCase())) return true;
  return last[1].length <= 2 && !/\d\s$/.test(before.slice(0, last.index));
}

export function sentencesOf(text) {
  const masked = text.replace(LINK_SHAPE, (link) =>
    link.replace(/[.!?…]/g, "\uE001")
  );
  const parts = [];
  let start = 0;
  for (const match of masked.matchAll(SENTENCE_BREAK)) {
    const before = masked.slice(0, match.index);
    if (
      NUMBERED_END.test(before) ||
      endsWithAbbreviation(before.replace(/№\s*\d+/gu, "№"))
    )
      continue;
    parts.push(text.slice(start, match.index));
    start = match.index + match[0].length;
  }
  parts.push(text.slice(start));
  return parts;
}

const wordsOf = (text) => [...text.matchAll(TOKEN)];

const isGenericWord = (word, locale) =>
  GENERIC_ANCHOR_WORDS.has(word.toLowerCase()) ||
  FUNCTION_WORDS[locale].has(word.toLowerCase());

// Links exactly as the storefront renders them; the anchors stay in the text.
function flatten(text, locale = "uk") {
  const anchors = [];
  const links = [];
  let flat = "";
  parseFaqText(text, locale).forEach((paragraph, index) => {
    if (index) flat += "\n\n";
    for (const part of paragraph) {
      if (typeof part === "string") flat += part;
      else {
        anchors.push({
          from: flat.length,
          to: flat.length + part.text.length,
          informative: wordsOf(part.text).some(
            ([word]) => !isGenericWord(word, locale)
          )
        });
        links.push({ label: part.text, href: part.href });
        flat += part.text;
      }
    }
  });
  return { text: flat, anchors, links };
}

export const visibleText = (text) =>
  flatten(text).text.replace(/\s+/g, " ").trim();

export const linksOf = (text, locale = "uk") => flatten(text, locale).links;

const normalizeApostrophe = (word) => word.replace(/[’ʼ]/g, "'").toLowerCase();

const isNumberWord = (word, locale) =>
  NUMBER_WORDS[locale].has(normalizeApostrophe(word));

function hasFact(text, locale) {
  return wordsOf(text).some(
    ([word]) => FACT_TOKEN.test(word) || isNumberWord(word, locale)
  );
}

const outside = (position, anchors) =>
  !anchors.some(({ from, to }) => position >= from && position < to);

const withoutAnchors = (text, anchors) =>
  text
    .split("")
    .map((char, index) => (outside(index, anchors) ? char : " "))
    .join("");

const isRunGap = (gap, locale) =>
  gap.length > 0 &&
  /^[\p{L}\s,;.:…+/|•·–—-]*$/u.test(gap) &&
  wordsOf(gap).every(
    ([word]) =>
      RUN_WORDS[locale].has(word.toLowerCase()) ||
      RUN_GAP_WORDS.has(word.toLowerCase())
  );

export function citiesIn(text, locale) {
  const found = [];
  for (const { id, pattern } of CITY_ENTRIES[locale])
    for (const match of text.matchAll(pattern))
      found.push({
        id,
        form: match[0],
        from: match.index,
        to: match.index + match[0].length
      });
  const kept = found.filter((city) => {
    if (city.id === "rivne") {
      if (text.trim() === city.form) return true;
      if (AMBIGUOUS_FORMS.has(city.form) && text.slice(0, city.from).trim())
        return true;
    } else if (!LOWERCASE_SUMY.has(city.form)) return true;
    return found.some((other) =>
      other.from > city.from
        ? isRunGap(text.slice(city.to, other.from), locale)
        : other.to <= city.from &&
          isRunGap(text.slice(other.to, city.from), locale)
    );
  });
  const ids = new Set(kept.map(({ id }) => id));
  return {
    ids,
    count: ids.size,
    spans: kept.map(({ from, to }) => [from, to])
  };
}

const CITY_WORDS = words("місто город");

// "м." or "г." counts as a marker only with its period right before a city.
const isCityMarker = (text, word, index, spans) => {
  const lower = word.toLowerCase();
  if (!CITY_ABBREVIATIONS.has(lower) && !CITY_WORDS.has(lower)) return false;
  const marker = CITY_ABBREVIATIONS.has(lower) ? /^\.\s*/u : /^\s+/u;
  const after = text.slice(index + word.length).match(marker);
  return (
    Boolean(after) &&
    spans.some(([from]) => from === index + word.length + after[0].length)
  );
};

function contentWords(text, locale, spans, anchors, hard = false) {
  const generic = hard ? HARD_GENERIC_ANCHOR_WORDS : GENERIC_ANCHOR_WORDS;
  return wordsOf(text).filter(({ 0: word, index }) => {
    if (spans.some(([from, to]) => index < to && index + word.length > from))
      return false;
    const lower = word.toLowerCase();
    const anchor = anchors.find(({ from, to }) => index >= from && index < to);
    if (anchor) {
      if (generic.has(lower)) return false;
      const label = text.slice(anchor.from, anchor.to);
      if (/^(?:за\s+посиланням|по\s+ссылке)$/iu.test(label.trim()))
        return false;
      if (!spans.some(([from, to]) => from < anchor.to && to > anchor.from))
        return true;
    }
    return !(
      FUNCTION_WORDS[locale].has(lower) ||
      isCityMarker(text, word, index, spans)
    );
  });
}

function analyse(sentence, locale) {
  const { text: visible, anchors } = flatten(sentence, locale);
  // Preserve offsets into the visible text when masking list syntax.
  const marker = /(?:№\s*)?\d+[.)]?\s*(?=\p{L})/gu;
  const blank = (match) => " ".repeat(match.length);
  const unnumbered = visible.match(marker)?.length >= 2
    ? visible.replace(marker, blank)
    : visible;
  const text = unnumbered.replace(
    /(?<!\p{L})(?:а\s+також|а\s+также|та\s+ін\.|и\s+др\.)(?!\p{L})/giu,
    blank
  );
  const { count, spans } = citiesIn(text, locale);
  return {
    text,
    anchors,
    count,
    spans,
    words: contentWords(text, locale, spans, anchors).length,
    hardWords: contentWords(text, locale, spans, anchors, true).length,
    fact: hasFact(text, locale)
  };
}

const ROUTE_FROM = /(?<!\p{L})(?:з|із|зі|від|из|с|со|от)\s+(?:[мг]\.\s*)?$/iu;
const ROUTE_TO = /(?<!\p{L})(?:до|на|в|у|во|к|ко)\s+(?:[мг]\.\s*)?$/iu;

function isRoute(text, [from, to], [next]) {
  const before = text.slice(0, from);
  const gap = text.slice(to, next).replace(/^\s*[-–—]?\s*/u, "");
  return (
    (ROUTE_FROM.test(before) && gap.search(ROUTE_TO) === 0) ||
    (ROUTE_TO.test(before) && gap.search(ROUTE_FROM) === 0)
  );
}

// The only hard failure, read on a whole message string: two or more cities and
// no word besides them and no number, number word or placeholder.
export function bareCityList(message, locale) {
  const { count, hardWords, fact, text, spans } = analyse(message, locale);
  if (count < 2 || fact || hardWords > 0) return null;
  const ordered = [...spans].sort(([a], [b]) => a - b);
  let unpaired = 0;
  for (let i = 0; i < ordered.length; i++) {
    if (ordered[i + 1] && isRoute(text, ordered[i], ordered[i + 1])) i++;
    else unpaired++;
  }
  if (unpaired < 2) return null;
  return `names ${count} cities and states nothing else`;
}

const functionWordsAtEnd = (locale) =>
  new RegExp(
    `(?:(?<!\\p{L})(?:${[...RUN_WORDS[locale]].join("|")})\\.?\\s*)+$`,
    "iu"
  );
const functionWordsAtStart = (locale) =>
  new RegExp(
    `^\\s*(?:(?:${[...RUN_WORDS[locale]].join("|")})(?!\\p{L})\\.?\\s*)+`,
    "iu"
  );

const hasDeliveryDetail = ({ text, anchors }, locale) =>
  DELIVERY_DETAIL[locale].test(withoutAnchors(text, anchors));

const cityRuns = ({ text, spans }, locale) => {
  const sorted = [...spans].sort((a, b) => a[0] - b[0]);
  const runs = [];
  for (const span of sorted) {
    const run = runs.at(-1);
    if (run && isRunGap(text.slice(run.at(-1)[1], span[0]), locale))
      run.push(span);
    else runs.push([span]);
  }
  return runs.filter((run) => run.length >= 3);
};

const isLabelled = (before, locale) =>
  /[:—–]$|\s-$/.test(before.replace(functionWordsAtEnd(locale), "").trimEnd());

const startsSentence = (before, locale) =>
  !before.replace(functionWordsAtStart(locale), "").trim();

const closesSentence = ({ text, anchors }, run) =>
  /^[\s.!?…)»"”]*$/.test(
    text
      .slice(run.at(-1)[1])
      .split("")
      .filter((_, index) => outside(run.at(-1)[1] + index, anchors))
      .join("")
  );

// Each reason is advisory: it never fails a test.
const ADVISORY_REASONS = {
  "no-fact": (sentence, container, locale) => {
    const around = analyse(container, locale);
    return (
      !around.fact &&
      !around.anchors.some(({ informative }) => informative) &&
      !hasDeliveryDetail(sentence, locale)
    );
  },
  "list-run": (sentence, container, locale) =>
    !hasDeliveryDetail(sentence, locale) &&
    cityRuns(sentence, locale).some((run) => {
      const before = sentence.text.slice(0, run[0][0]);
      return (
        isLabelled(before, locale) ||
        startsSentence(before, locale) ||
        closesSentence(sentence, run)
      );
    }),
  ratio: (sentence) => sentence.words < Math.ceil(sentence.count / 2),
  thin: (sentence) =>
    !sentence.fact && sentence.words >= 1 && sentence.words <= 2
};

export function cityListAdvisory(sentence, locale, container = sentence) {
  const own = analyse(sentence, locale);
  if (own.count < 2) return null;
  const reasons = Object.entries(ADVISORY_REASONS)
    .filter(([, applies]) => applies(own, container, locale))
    .map(([name]) => name);
  if (!reasons.length) return null;
  return {
    reasons,
    detail: `${reasons.join(", ")}; ${visibleText(sentence)}; ${own.count} cities, ${own.words} other words`
  };
}

export function adviseCityList(where, sentence, locale, container = sentence) {
  try {
    const found = cityListAdvisory(sentence, locale, container);
    if (found) advise("city-list", where, found.detail);
  } catch {
    // Advisories never fail a run.
  }
}
