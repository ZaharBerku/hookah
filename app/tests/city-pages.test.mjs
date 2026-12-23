import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import {
  DELIVERY_FACT_PATTERNS,
  advise,
  adviseDetails,
  adviseFacts,
  adviseUnless
} from "./support/advisories.mjs";
import { AGE_LINE } from "./support/age-line.mjs";
import { faqLinksAdvice, linkDensityAdvice } from "./support/link-norm.mjs";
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
const recorded = JSON.parse(
  readFileSync(resolve(src, "utils/catalog/cityDelivery.json"), "utf8")
);

const load = createLoader({});
const {
  CATALOG_LANDINGS,
  CITY_SLUGS,
  LANDING_SECTIONS,
  getCatalogLandingMessages,
  MAIN_CITIES,
  landingNamespace,
  landingPath,
  sameCityLandings
} = load(resolve(src, "utils/catalog/catalogLandings.ts"));
const {
  cityDeliveryBlock,
  cityDeliveryOf,
  citySelectionTexts,
  sameCityText,
  withDeliveryFacts
} = load(resolve(src, "utils/catalog/cityDelivery.ts"));
const { parseFaqText } = load(resolve(src, "utils/faqText.ts"));

const NEW_CITY_COUNTS = {
  "ivano-frankivsk": [37, 4, 214],
  ternopil: [27, 7, 445],
  lutsk: [27, 2, 297],
  uzhhorod: [22, 6, 120],
  chernivtsi: [33, 6, 327]
};
const CITY_PAGES = CATALOG_LANDINGS.filter(({ city }) => city);
const SECTIONS = [...new Set(CITY_PAGES.map(({ section }) => section))];
const TEXT_SECTIONS = SECTIONS;
const pagesWithTexts = (locale) =>
  CITY_PAGES.filter(({ section, slug }) =>
    getCatalogLandingMessages(messages[locale], section, slug)
  );

// Every inflected form of every city name, so a city counts wherever it is named.
const CITY_STEMS = {
  uk: {
    kyiv: /Ки[їє]в/,
    kharkiv: /Харк[іо]в/,
    lviv: /Льв[іо]в/,
    odesa: /Одес/,
    dnipro: /Дніпр/,
    zaporizhzhia: /Запоріж/,
    vinnytsia: /Вінниц/,
    zhytomyr: /Житомир/,
    khmelnytskyi: /Хмельниць/,
    poltava: /Полтав/,
    cherkasy: /Черкас/,
    rivne: /Рівн/,
    "ivano-frankivsk": /Івано-Франківськ/,
    ternopil: /Терноп[іо]л/,
    lutsk: /Луцьк/,
    uzhhorod: /Ужгород/,
    chernivtsi: /Чернівц/,
    other: /Чернігів|Чернігов|Суми|Сумах|Миколаїв|Херсон|Кропивницьк/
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
    rivne: /Ровно/,
    "ivano-frankivsk": /Ивано-Франковск/,
    ternopil: /Тернопол/,
    lutsk: /Луцк/,
    uzhhorod: /Ужгород/,
    chernivtsi: /Черновц/,
    other: /Чернигов|Сумы|Сумах|Николаев|Херсон|Кропивницк/
  }
};
const FACT_CHECK = {
  uk: [
    ...DELIVERY_FACT_PATTERNS.uk,
    /(?<!\p{L})склад(у|і|ом|ах)?(?!\p{L})/giu,
    /!/g
  ],
  ru: [
    ...DELIVERY_FACT_PATTERNS.ru,
    /(?<!\p{L})склад(а|е|ом)?(?!\p{L})/giu,
    /!/g
  ]
};
const BUY_PREFIX = [/^(купити|купить)/giu];
const BANNED = {
  uk: [
    /широкий асортимент/i,
    /ідеальн/i,
    /найкращ/i,
    /безпечн|нешкідлив|корисн|здоров/i,
    /знижк|акці|бонус|подарун|розпродаж/i
  ],
  ru: [
    /широкий ассортимент/i,
    /идеальн/i,
    /лучш/i,
    /безопасн|безвредн|полезн|здоров/i,
    /скидк|акци|бонус|подарок|распродаж/i
  ]
};
// Instructions to ask or tell the manager something, which the delivery terms never ask for.
const ASK_MANAGER = {
  uk: /уточн|спит|питайте|з'ясуйте|скажіть|попросіть|повідомте|домовтеся/i,
  ru: /уточн|спрос|спраш|выясните|скажите|попросите|сообщите|договоритесь/i
};
// Pod pages may name buying but never urge it or promise a bargain.
const POD_FORBIDDEN =
  /купите|купіть|купи(?![а-яёіїєґ])|замовляй|купуй|знижк|скидк|акці|акци|хіт|хит|найкращ|лучш|вигідн|выгодн|шкод|вред|здоров|дешев|бонус|безпечн|безопасн|промо|безкоштовн|бесплатн|недорог|закажи|заказывай|замов(?![а-яёіїєґ])|замовте|придбай|покупай/i;
const SIMILARITY_LIMIT = 0.3;

const plain = (text) => text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
const wordCount = (texts) =>
  texts
    .map(plain)
    .join(" ")
    .split(/\s+/)
    .filter((word) => /\p{L}/u.test(word)).length;
const hrefs = (text, locale) =>
  parseFaqText(text, locale)
    .flat()
    .filter((part) => typeof part !== "string")
    .map((part) => part.href);
const withoutSiteName = (title) => title.replace(/ \| Hookah Store$/, "");
const pairs = (items) =>
  items.flatMap((first, index) =>
    items.slice(index + 1).map((second) => [first, second])
  );

const pageOf = (locale, landing) => {
  const m = messages[locale];
  const { section, slug } = landing;
  const entry = withDeliveryFacts(
    m,
    getCatalogLandingMessages(m, section, slug),
    section,
    slug
  );
  const block = cityDeliveryBlock(m, section, slug, {
    adultsOnly: LANDING_SECTIONS[section].adultsOnly,
    linkedInFaq: true
  });
  const sameCity = sameCityText(
    m,
    slug,
    sameCityLandings(landing, m).map((other) => ({
      section: other.section,
      href: `/${locale}/${landingPath(other)}`
    }))
  );
  const selection = landing.selection
    ? citySelectionTexts(m, section, slug)
    : undefined;
  return {
    key: `${section}/${slug}`,
    where: `${locale} ${landingNamespace(landing)}`,
    landing,
    entry,
    block,
    sameCity,
    selection
  };
};

// Everything a city page writes besides its product cards.
const ownTexts = ({ entry, block, sameCity, selection }) => [
  entry.title,
  entry.selectionText ?? "",
  withoutSiteName(entry.Metadata.title),
  entry.Metadata.description,
  ...(selection ? [selection.heading, selection.all] : []),
  ...(entry.delivery ?? []).flatMap(({ title, paragraphs }) => [
    title,
    ...paragraphs
  ]),
  ...entry.sections.flatMap(({ title, paragraphs }) => [
    ...(title ? [title] : []),
    ...paragraphs
  ]),
  ...(entry.faqTitle ? [entry.faqTitle] : []),
  ...entry.faq.flatMap(({ title, subtitle }) => [title, subtitle]),
  ...(block ? [block.title, ...block.items, block.note] : []),
  ...(sameCity ? [sameCity] : [])
];

const sectionTexts = ({ entry }) =>
  entry.sections.flatMap(({ paragraphs }) => paragraphs);
const faqAnswers = ({ entry }) => entry.faq.map(({ subtitle }) => subtitle);

const parentOf = (locale, section) => {
  const m = messages[locale];
  const node = {
    hookah: {
      title: m.Hookah.title,
      Metadata: m.Hookah.Metadata,
      sections: m.Hookah.Main.sections,
      faq: m.Hookah.Main.faq
    },
    swipe: m.Tobacco.Brands.swipe,
    pod: m.Pod.Types["pod-systemy"],
    coal: { ...m.Coal.Main, title: m.Coal.title, Metadata: m.Coal.Metadata },
    bong: m.Bong.Types.bonhy
  }[section];
  const links = m.CityLandings[section]?.Links?.sections ?? [];
  return {
    key: `${section} parent`,
    title: node.Metadata.title,
    description: node.Metadata.description,
    texts: [
      node.title,
      withoutSiteName(node.Metadata.title),
      node.Metadata.description,
      ...[...(node.sections ?? []), ...links].flatMap(
        ({ title, paragraphs }) => [...(title ? [title] : []), ...paragraphs]
      ),
      ...(node.faq ?? []).flatMap(({ title, subtitle }) => [title, subtitle])
    ]
  };
};

// City names and numbers are masked, so two pages only differ by their own wording.
const shinglesOf = (texts, locale, size = 5) => {
  const words = texts
    .map(plain)
    .join(" \n ")
    .replace(/[’ʼ`]/g, "'")
    .replace(/(?:Івано-Франківськ|Ивано-Франковск)\p{L}*/giu, "@city")
    .match(/@city|[\p{L}\p{N}']+/gu)
    .map((word) => {
      if (/\d/.test(word)) return "#";
      return Object.values(CITY_STEMS[locale]).some((stem) =>
        new RegExp(`^${stem.source}`, "i").test(word)
      )
        ? "@city"
        : word.toLowerCase();
    });
  return new Set(
    words
      .slice(0, Math.max(words.length - size + 1, 0))
      .map((_, index) => words.slice(index, index + size).join(" "))
  );
};
const jaccard = (first, second) => {
  const shared = [...first].filter((item) => second.has(item)).length;
  return shared / (first.size + second.size - shared);
};

test("a hyphenated city and its inflections occupy one shingle token", () => {
  for (const [locale, city, variants] of [
    ["uk", "Рівне", ["Івано-Франківськ", "Івано-Франківськом"]],
    ["ru", "Ровно", ["Ивано-Франковск", "Ивано-Франковске"]]
  ]) {
    const shingles = (name) =>
      shinglesOf([`one two ${name} three four five`], locale);
    for (const variant of variants)
      assert.equal(jaccard(shingles(city), shingles(variant)), 1);
  }
});

test("the recorded Nova Poshta data covers every city page with sane values", () => {
  assert.match(recorded.recordedAt, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(new Date(recorded.recordedAt) <= new Date(), "recorded in future");
  assert.equal(recorded.sender, "kyiv");
  for (const section of SECTIONS) {
    const parcel = recorded.parcels[section];
    assert.ok(parcel?.weight > 0 && parcel.cost > 0, section);
  }
  assert.deepEqual(Object.keys(recorded.cities).sort(), [...CITY_SLUGS].sort());
  for (const [city, facts] of Object.entries(recorded.cities)) {
    const date = facts.recordedAt ?? recorded.recordedAt;
    assert.match(date, /^\d{4}-\d{2}-\d{2}$/, city);
    assert.ok(new Date(date) <= new Date(), city);
    assert.deepEqual(
      Object.keys(facts.prices).sort(),
      [...SECTIONS].sort(),
      city
    );
    assert.match(facts.ref, /^[0-9a-f-]{36}$/, city);
    for (const days of Object.values(facts.days))
      assert.ok(Number.isInteger(days) && days >= 0 && days <= 5, city);
    for (const [section, price] of Object.entries(facts.prices)) {
      assert.ok(recorded.parcels[section], `${city} ${section}`);
      assert.ok(price.branch > 0, `${city} ${section}`);
      assert.ok(price.courier >= price.branch, `${city} ${section}`);
    }
    assert.ok(facts.branches > 0, city);
    assert.ok(facts.cargoBranches <= facts.branches, city);
    assert.ok(facts.postomats >= 0, city);
  }
  for (const { section, slug } of CITY_PAGES)
    assert.ok(cityDeliveryOf(section, slug), `${section}/${slug}`);
  assert.equal(cityDeliveryOf("hookah", "london"), undefined);
  assert.equal(cityDeliveryOf("cartridge", "kyiv"), undefined);
});

test("the delivery block states the recorded term, prices, branch counts and date", () => {
  const facts = recorded.cities;
  const kyiv = cityDeliveryBlock(messages.uk, "hookah", "kyiv");
  assert.deepEqual(kyiv, {
    title: "Доставка по Києву",
    items: [
      messages.uk.CityDelivery.sent,
      `До відділення: орієнтовно ${facts.kyiv.prices.hookah.branch} грн, зазвичай 1 день після відправлення.`,
      `Кур'єр: орієнтовно ${facts.kyiv.prices.hookah.courier} грн, зазвичай 1 день після відправлення. Обирається при оформленні.`,
      `Відділень Нової пошти в Києві: ${facts.kyiv.branches}. Поштоматів: ${facts.kyiv.postomats}.`
    ],
    note: `Тариф Нової пошти на ${recorded.recordedAt.split("-").reverse().join(".")}. Посилка 3 кг, оголошена вартість 2000 грн. Відправлення в будній день, оплачує отримувач. [Умови доставки й оплати](/uk/delivery-payment).`
  });
  assert.deepEqual(facts.kyiv.days, { branch: 1, courier: 1 });

  const pod = cityDeliveryBlock(messages.ru, "pod", "kharkiv", {
    adultsOnly: true
  });
  assert.equal(pod.title, "Доставка в Харьков");
  assert.equal(
    pod.items[1],
    `В отделение: ориентировочно ${Math.round(facts.kharkiv.prices.pod.branch)} грн, обычно 1 день после отправки.`
  );
  assert.equal(pod.items.at(-1), messages.ru.CityDelivery.adults);
  assert.match(pod.note, /Посылка 0,3 кг, объявленная стоимость 700 грн/);

  assert.equal(facts.dnipro.days.courier, 2);
  const dnipro = cityDeliveryBlock(messages.uk, "swipe", "dnipro");
  assert.equal(
    dnipro.items[2],
    `Кур'єр: орієнтовно ${facts.dnipro.prices.swipe.courier} грн, до 2 днів після відправлення. Обирається при оформленні.`
  );
  assert.ok(!dnipro.items.includes(messages.uk.CityDelivery.adults));
  assert.equal(cityDeliveryBlock(messages.uk, "hookah", "london"), undefined);
  assert.equal(cityDeliveryBlock({}, "hookah", "kyiv"), undefined);
});

test("new delivery blocks interpolate each city's own counts, prices and date", () => {
  for (const [slug, counts] of Object.entries(NEW_CITY_COUNTS)) {
    const row = recorded.cities[slug];
    assert.deepEqual(
      [row.branches, row.cargoBranches, row.postomats],
      counts,
      slug
    );
    const date = row.recordedAt ?? recorded.recordedAt;
    const formattedDate = date.split("-").reverse().join(".");
    for (const section of SECTIONS) {
      const facts = cityDeliveryOf(section, slug);
      assert.equal(facts.recordedAt, date);
      for (const locale of LOCALES) {
        const block = cityDeliveryBlock(messages[locale], section, slug, {
          linkedInFaq: true
        });
        assert.ok(block.note.includes(formattedDate), slug);
        for (const [index, key] of [
          [1, "branch"],
          [2, "courier"]
        ]) {
          assert.ok(
            block.items[index].includes(
              ` ${Math.round(row.prices[section][key])} грн`
            )
          );
        }
        assert.ok(block.items[3].includes(`: ${counts[0]}.`));
        assert.ok(block.items[3].includes(`: ${counts[2]}.`));
      }
    }
  }
});

test("transit placeholders never repeat one or promise an exact day for a range", () => {
  for (const locale of LOCALES) {
    const messagesForLocale = messages[locale];
    const range = locale === "uk" ? "1–2 дні" : "1–2 дня";
    const limit = locale === "uk" ? "до 2 днів" : "до 2 дней";
    for (const [city, expected] of [
      ["kyiv", ["1 день", "1 день"]],
      ["dnipro", ["1 день", range]],
      ["zaporizhzhia", [range, range]]
    ]) {
      assert.deepEqual(
        withDeliveryFacts(
          messagesForLocale,
          ["{days}", "{courierDays}"],
          "hookah",
          city
        ),
        expected
      );
    }
    for (const landing of pagesWithTexts(locale)) {
      const { block, entry, key } = pageOf(locale, landing);
      const { days } = recorded.cities[landing.slug];
      for (const [index, count] of [
        [1, days.branch],
        [2, days.courier]
      ]) {
        if (count === 2) assert.ok(block.items[index].includes(limit), key);
        assert.doesNotMatch(block.items[index], /через 2 дн/u, key);
      }
      assert.doesNotMatch(
        JSON.stringify([entry, block]),
        /1–1(?=–|\s+д)/u,
        key
      );
    }
  }
});

test("counts after a number agree with it, except after a preposition that takes the genitive", () => {
  const facts = recorded.cities.kyiv;
  const filled = withDeliveryFacts(
    messages.uk,
    ["У місті {branches} відділень", "в одному з {branches} відділень"],
    "hookah",
    "kyiv"
  );
  assert.equal(facts.branches % 10 >= 2 && facts.branches % 10 <= 4, true);
  assert.deepEqual(filled, [
    `У місті ${facts.branches} відділення`,
    `в одному з ${facts.branches} відділень`
  ]);
});

test("city texts quote recorded facts through placeholders that always resolve", () => {
  const facts = recorded.cities.lviv;
  const filled = withDeliveryFacts(
    messages.uk,
    {
      a: "{branches} і {postomats}, {cargo}",
      b: [
        "{branchPrice}/{courierPrice}/{courierExtra}",
        "{days}, {courierDays}"
      ],
      c: "{weight} кг, {cost} грн, {unknown}"
    },
    "pod",
    "lviv"
  );
  assert.deepEqual(filled, {
    a: `${facts.branches} і ${facts.postomats}, ${facts.cargoBranches}`,
    b: [
      [
        Math.round(facts.prices.pod.branch),
        Math.round(facts.prices.pod.courier),
        Math.round(facts.prices.pod.courier - facts.prices.pod.branch)
      ].join("/"),
      "1 день, 1 день"
    ],
    c: "0,3 кг, 700 грн, {unknown}"
  });
  for (const locale of LOCALES)
    for (const landing of pagesWithTexts(locale)) {
      const page = pageOf(locale, landing);
      assert.ok(page.block, page.key);
      for (const text of ownTexts(page))
        assert.doesNotMatch(text, /\{\w+\}/, `${locale} ${page.key}: ${text}`);
    }
});

test("city texts make only the comparisons the recorded data supports", () => {
  const { cities } = recorded;
  for (const section of ["hookah", "swipe", "pod"])
    for (const city of CITY_SLUGS.filter((slug) => slug !== "kyiv"))
      assert.ok(
        cities.kyiv.prices[section].branch <
          cities[city].prices[section].branch,
        `kyiv ${section} is cheaper than ${city}`
      );
  assert.ok(cities.dnipro.days.courier > cities.dnipro.days.branch);
  assert.ok(cities.vinnytsia.postomats > cities.vinnytsia.branches);
});

test("the delivery block renders a heading, a list, a small note and the same-city links", () => {
  const { CityDelivery } = createLoader({
    "next/link": ({ href, className, children }) =>
      createElement("a", { href, className }, children)
  })(resolve(src, "componets/organisms/CityDelivery/index.tsx"));
  const { block, landing } = pageOf(
    "uk",
    CITY_PAGES.find(
      ({ section, slug }) => section === "swipe" && slug === "odesa"
    )
  );
  const sameCity = sameCityText(
    messages.uk,
    "odesa",
    sameCityLandings(landing, messages.uk).map((other) => ({
      section: other.section,
      href: `/uk/${landingPath(other)}`
    }))
  );
  assert.equal(
    sameCity,
    "З доставкою в Одесу також: [кальяни](/uk/hookah/odesa), [бонги](/uk/bong/bonhy/odesa), [вугілля](/uk/coal/odesa) і [под-системи](/uk/pod/pod-systemy/odesa)."
  );
  const markup = renderToStaticMarkup(
    createElement(CityDelivery, { block, sameCity, locale: "uk" })
  );
  assert.match(markup, /<h2[^>]*>Доставка в Одесу<\/h2>/);
  assert.equal(markup.match(/<li>/g).length, block.items.length);
  assert.match(markup, /<p class="[^"]*text-xs[^"]*">Тариф Нової пошти на /);
  assert.doesNotMatch(markup, /href="\/uk\/delivery-payment"/);
  assert.match(
    markup,
    /<a href="\/uk\/hookah\/odesa" class="underline">кальяни<\/a>/
  );
  assert.equal(
    sameCityText(messages.uk, "rivne", []),
    undefined,
    "no sentence without other pages"
  );
});

test("section menus link exactly the cities with texts in their locale", async () => {
  const { landingCityMenu } = createLoader({
    "next-intl/server": { getMessages: async ({ locale }) => messages[locale] }
  })(resolve(src, "lib/landingCityLinks.ts"));
  for (const locale of LOCALES)
    for (const section of ["swipe", "pod", "bong", "coal"]) {
      const menu = landingCityMenu(messages[locale], locale, section);
      assert.deepEqual(
        menu.links.map(({ href }) => href),
        CITY_SLUGS.filter((slug) =>
          getCatalogLandingMessages(messages[locale], section, slug)
        ).map((slug) => `/${locale}/${LANDING_SECTIONS[section].path}/${slug}`),
        `${locale} ${section}`
      );
      assert.ok(menu.summary, section);
      const hubText = menu.sections
        .flatMap(({ paragraphs }) => paragraphs)
        .join(" ");
      const links = hrefs(hubText, locale);
      assert.equal(
        landingCityMenu(messages[locale], locale, "hookah"),
        undefined
      );
      assert.deepEqual(
        links,
        [
          ...(["pod", "swipe"].includes(section)
            ? [`/${locale}/${LANDING_SECTIONS[section].path}/kyiv`]
            : []),
          ...(section === "coal" ? [] : [`/${locale}/delivery-payment`])
        ],
        `${locale} ${section} hub links the right pages`
      );
    }
});

test("indexable city pages enter the sitemap in both locales once their section has products, the others stay out", () => {
  const sitemapLandings = createLoader({})(
    resolve(src, "app/sitemapCatalogLandings.ts")
  ).default;
  const totals = Object.fromEntries(
    CATALOG_LANDINGS.map((landing) => [landingPath(landing), 5])
  );
  const index = { uk: new Map(), ru: new Map() };
  const urls = sitemapLandings(index, { uk: totals, ru: totals }).map(
    ({ url }) => url.replace(/^https?:\/\/[^/]+/, "")
  );
  for (const landing of CITY_PAGES)
    for (const locale of LOCALES)
      assert.equal(
        urls.includes(`/${locale}/${landingPath(landing)}`),
        Boolean(
          getCatalogLandingMessages(
            messages[locale],
            landing.section,
            landing.slug
          )
        ),
        `${locale} ${landingPath(landing)}`
      );
});

for (const locale of LOCALES) {
  const translated = pagesWithTexts(locale);
  test(`${locale} every registered city page has texts`, () => {
    assert.deepEqual(
      CITY_PAGES.filter((landing) => !translated.includes(landing)).map(
        landingPath
      ),
      []
    );
  });
  const pages = translated.map((landing) => pageOf(locale, landing));

  test(`${locale} city page metadata is unique and fits search snippets`, () => {
    const parents = TEXT_SECTIONS.map((section) => parentOf(locale, section));
    const titles = [
      ...pages.map(({ entry }) => entry.Metadata.title),
      ...parents.map(({ title }) => title)
    ];
    const descriptions = [
      ...pages.map(({ entry }) => entry.Metadata.description),
      ...parents.map(({ description }) => description)
    ];
    const headings = pages.map(({ entry }) => entry.title);
    assert.equal(new Set(titles).size, titles.length, "titles");
    assert.equal(new Set(descriptions).size, descriptions.length);
    assert.equal(new Set(headings).size, headings.length, "headings");
    for (const { key, entry, landing, where } of pages) {
      const { title, description } = entry.Metadata;
      assert.ok(title.endsWith(" | Hookah Store"), key);
      assert.ok(title.length <= 65, `${key}: ${title.length}`);
      assert.ok(
        description.length >= 100 && description.length <= 160,
        `${key}: ${description.length} ${description}`
      );
      const own = CITY_STEMS[locale][landing.slug];
      for (const text of [entry.title, title, description])
        assert.match(text, own, `${key}: ${text}`);
      assert.notEqual(entry.title, withoutSiteName(title), key);
      assert.ok(
        Array.isArray(entry.faq) && entry.faq.length > 0,
        `${locale} ${key} FAQ`
      );
      const paragraphs = sectionTexts({ entry });
      assert.ok(
        paragraphs.some((text) => text.trim()),
        `${locale} ${key} paragraphs`
      );
      const count = entry.faq.length;
      adviseDetails(
        "faq-size",
        where,
        landing.section === "hookah" &&
          (count < 2 || count > 5) &&
          `${count} questions (hookah city guide: 2–5)`,
        (count < 4 || count > 6) &&
          `${count} questions (indexable city guide: 4–6)`
      );
      assert.match(title, /[зс] доставко[юй]/u, key);
      assert.match(entry.title, /[зс] доставко[юй]/u, key);
      adviseFacts(`${where}.Metadata.title`, title, BUY_PREFIX);
      adviseFacts(`${where}.title`, entry.title, BUY_PREFIX);
      adviseUnless(
        paragraphs.length >= 2 && paragraphs.length <= 3,
        "paragraphs",
        where,
        `${paragraphs.length} paragraphs (guide: 2–3)`
      );
      assert.ok(
        hrefs(ownTexts(pageOf(locale, landing)).join(" "), locale).includes(
          `/${locale}/delivery-payment`
        ),
        key
      );
    }
  });

  test(`${locale} city texts keep to the wording rules`, () => {
    for (const page of pages) {
      for (const text of ownTexts(page)) {
        const flat = plain(text);
        for (const pattern of BANNED[locale])
          assert.doesNotMatch(flat, pattern, `${page.key}: ${flat}`);
        assert.doesNotMatch(flat, ASK_MANAGER[locale], `${page.key}: ${flat}`);
        adviseFacts(page.where, flat, FACT_CHECK[locale]);
        if (locale === "ru")
          assert.doesNotMatch(flat, /[іїєґІЇЄҐ]/, `${page.key}: ${flat}`);
        if (locale === "uk")
          assert.doesNotMatch(flat, /[ыэъёЫЭЪЁ]/, `${page.key}: ${flat}`);
        if (page.landing.section === "pod")
          assert.doesNotMatch(flat, POD_FORBIDDEN, `${page.key}: ${flat}`);
      }
      if (LANDING_SECTIONS[page.landing.section].adultsOnly)
        assert.ok(
          ownTexts(page).some((text) => AGE_LINE.test(text)),
          `${page.key} states the age limit`
        );
    }
  });

  test(`${locale} city texts link live pages of the same language`, () => {
    const m = messages[locale];
    const missingLinks = new Map();
    for (const page of pages) {
      const own = `/${locale}/${landingPath(page.landing)}`;
      const { section, slug } = page.landing;
      const raw = getCatalogLandingMessages(m, section, slug);
      const blocks = [
        ...[...(raw.delivery ?? []), ...raw.sections].flatMap(
          ({ paragraphs }) => paragraphs
        ),
        ...faqAnswers({ entry: raw })
      ];
      const missing = blocks.filter(
        (block) =>
          /\{(?:days|courierDays|branchPrice|courierPrice|courierExtra)\}/.test(
            block
          ) && !hrefs(block, locale).includes(`/${locale}/delivery-payment`)
      ).length;
      if (missing) {
        const cities = missingLinks.get(section) ?? new Map();
        cities.set(slug, missing);
        missingLinks.set(section, cities);
      }
      const faqLinks = faqAnswers(page).flatMap((text) => hrefs(text, locale));
      // Hookah landings already report FAQ counts in the listing checks.
      if (page.landing.section !== "hookah")
        adviseDetails("faq-links", page.where, faqLinksAdvice(faqLinks.length));
      assert.equal(new Set(faqLinks).size, faqLinks.length, page.key);
      const texts = sectionTexts(page);
      const textLinks = texts.flatMap((text) => hrefs(text, locale));
      const details = [linkDensityAdvice(wordCount(texts), textLinks.length)];
      if (page.landing.section === "hookah") {
        const paragraphs = [...(raw.delivery ?? []), ...raw.sections].flatMap(
          ({ paragraphs, items = [] }) => [...paragraphs, ...items]
        );
        for (const [index, text] of paragraphs.entries()) {
          const words = wordCount([text]);
          const links = hrefs(text, locale).length;
          const limit = Math.max(1, Math.floor(words / 12));
          if (links > limit)
            details.push(
              `paragraph ${index + 1}: ${links} links in ${words} words (guide: at most ${limit})`
            );
        }
      }
      adviseDetails("link-density", page.where, ...details);
      assert.equal(new Set(textLinks).size, textLinks.length, page.key);
      for (const href of [...faqLinks, ...textLinks]) {
        assert.match(href, new RegExp(`^/${locale}/`), `${page.key}: ${href}`);
        assert.notEqual(href, own, `${page.key} links to itself`);
        assert.ok(isLiveRoute(m, href), `${page.key}: ${href} is not live`);
      }
    }
    for (const [section, cities] of missingLinks) {
      const total = [...cities.values()].reduce((sum, count) => sum + count, 0);
      const counts = [...cities].map(([slug, count]) => `${slug} (${count})`);
      advise(
        "delivery-link",
        `${locale} ${section}`,
        `${total} blocks: ${counts.join(", ")}`
      );
    }
  });

  test(`${locale} city pages stay below ${SIMILARITY_LIMIT} shingle similarity with each other and their parents`, () => {
    const shingles = new Map(
      pages.map((page) => [page.key, shinglesOf(ownTexts(page), locale)])
    );
    const checked = [];
    const compare = (first, second, a, b) => {
      const score = jaccard(a, b);
      checked.push(score);
      assert.ok(
        score <= SIMILARITY_LIMIT,
        `${first} / ${second}: ${score.toFixed(2)}`
      );
    };
    for (const section of TEXT_SECTIONS) {
      const own = pages.filter(({ landing }) => landing.section === section);
      for (const [first, second] of pairs(own))
        compare(
          first.key,
          second.key,
          shingles.get(first.key),
          shingles.get(second.key)
        );
      const parent = parentOf(locale, section);
      const parentShingles = shinglesOf(parent.texts, locale);
      for (const page of own)
        compare(page.key, parent.key, shingles.get(page.key), parentShingles);
    }
    for (const city of CITY_SLUGS) {
      const same = pages.filter(({ landing }) => landing.slug === city);
      for (const [first, second] of pairs(same))
        compare(
          first.key,
          second.key,
          shingles.get(first.key),
          shingles.get(second.key)
        );
    }
    assert.ok(checked.length > 100, `${checked.length} pairs`);
  });
}

// Ukrainian в/у: в after a vowel or before one, у after a consonant and before в, ф or льв.
test("Ukrainian city texts put в or у before a city as the sounds around it ask", () => {
  const vowelEnd = /[аеєиіїоуюя]$/i;
  const takesU = (word) => /^(в|ф|льв)/i.test(word);
  const startsVowel = (word) => /^[аеєиіїоуюя]/i.test(word);
  const expected = (before, word) =>
    takesU(word) ? "у" : startsVowel(word) || vowelEnd.test(before) ? "в" : "у";
  const cities = Object.entries(CITY_STEMS.uk)
    .filter(([city]) => city !== "other")
    .map(([, stem]) => stem.source);
  const pattern = new RegExp(
    `(\\S+) ([ув]) ((?:${cities.join("|")})\\p{L}*)`,
    "gu"
  );
  let checked = 0;
  for (const landing of pagesWithTexts("uk")) {
    const page = pageOf("uk", landing);
    const text = plain(ownTexts(page).join(" \n "));
    for (const [match, before, preposition, word] of text.matchAll(pattern)) {
      assert.equal(
        preposition,
        expected(before.replace(/[^\p{L}]+$/u, ""), word),
        `${page.key}: ${match}`
      );
      checked++;
    }
  }
  assert.ok(checked >= 100, `${checked}`);
});

const catalog = JSON.parse(
  readFileSync(
    new URL("./fixtures/city-selection-catalog.json", import.meta.url),
    "utf8"
  )
);
const PRODUCT_LIMIT = 0.5;
const setJaccard = (first, second) => {
  const shared = [...first].filter((item) => second.has(item)).length;
  return shared / (first.size + second.size - shared);
};
// What the section's own pages show, from the recorded catalog: its first page, each brand and each price landing.
const comparedListings = (section) => {
  const products = catalog.sections[section];
  const ids = (list) => new Set(list.map(({ odId }) => odId));
  const brands = [...new Set(products.map(({ brand }) => brand))].map(
    (brand) => [
      `brand ${brand}`,
      ids(products.filter((product) => product.brand === brand))
    ]
  );
  const prices = {
    hookah: [1500, 3000],
    swipe: [],
    pod: [500],
    bong: [],
    coal: []
  }[section].map((max) => [
    `up to ${max}`,
    ids(products.filter(({ price }) => price <= max))
  ]);
  return [
    ["parent first page", ids(products.slice(0, 24))],
    ...brands,
    ...prices
  ];
};
const SELECTIONS = CITY_PAGES.filter(({ selection }) => selection);

test("hookah and Swipe always have selections, other sections in main and new cities", () => {
  const mismatches = CITY_PAGES.filter(
    ({ section, slug, selection }) =>
      Boolean(selection) !==
      (section === "hookah" ||
        section === "swipe" ||
        MAIN_CITIES.includes(slug) ||
        Object.hasOwn(NEW_CITY_COUNTS, slug))
  );
  assert.deepEqual(mismatches.map(landingPath), []);
});

test("selections list in-stock products of their own section, each once", () => {
  for (const { section, slug, selection } of SELECTIONS) {
    const known = new Map(
      catalog.sections[section].map((product) => [product.odId, product])
    );
    const ids = selection.products.map(({ id }) => id);
    const reserves = (selection.fill ?? []).flatMap(
      ({ field, operator, value }) =>
        field === "odId" && operator === "in" ? value : []
    );
    const all = [...ids, ...reserves];
    assert.equal(new Set(all).size, all.length, `${section}/${slug}`);
    assert.ok(
      ids.length >= (section === "coal" ? 8 : 10),
      `${section}/${slug}: ${ids.length}`
    );
    for (const id of all) {
      assert.ok(known.has(id), `${section}/${slug}: unknown product ${id}`);
      const minimum = reserves.includes(id) ? FILL_MIN_UNITS : 1;
      assert.ok(
        known.get(id).units >= minimum,
        `${section}/${slug}: ${id} needs at least ${minimum} units`
      );
    }
  }
});

test(`city selections share at most ${PRODUCT_LIMIT} of their products with each other, the section's first page, a brand or a price landing`, () => {
  for (const section of TEXT_SECTIONS) {
    const own = SELECTIONS.filter((landing) => landing.section === section).map(
      ({ slug, selection }) => ({
        slug,
        ids: new Set(selection.products.map(({ id }) => id)),
        order: selection.products.map(({ id }) => id).join(",")
      })
    );
    for (const [first, second] of pairs(own)) {
      assert.ok(
        setJaccard(first.ids, second.ids) <= PRODUCT_LIMIT,
        `${section}: ${first.slug} / ${second.slug}`
      );
      assert.notEqual(first.order, second.order);
    }
    for (const page of own)
      for (const [name, ids] of comparedListings(section))
        assert.ok(
          setJaccard(page.ids, ids) <= PRODUCT_LIMIT,
          `${section}/${page.slug} / ${name}: ${setJaccard(page.ids, ids).toFixed(2)}`
        );
  }
});

const { FILL_MIN_UNITS, MIN_SELECTION_SIZE, orderSelection, selectionFilters } =
  load(resolve(src, "utils/catalog/landingSelections.ts"));

// The products a selection can show: its picks, and every product its fill-up conditions admit.
const reachable = (section, selection) => {
  const products = catalog.sections[section];
  const fill = selection.fill ?? [];
  const admitted = (product) =>
    fill.every(({ field, operator, value }) => {
      const actual = field === "brand.slug" ? product.brand : product[field];
      return operator === "in" ? value.includes(actual) : true;
    });
  const picks = new Set(selection.products.map(({ id }) => id));
  return products.filter(
    (product) => picks.has(product.odId) || (fill.length && admitted(product))
  );
};

const hasStockCount = (text) => {
  const withoutPackSizes = text
    .replace(
      /на (?:кілограм|килограмм) (?:припадає|приходится) \d+\s*шт\p{L}*/giu,
      ""
    )
    .replace(
      /по \d+\s*шт\p{L}* при (?:масі|массе) \d+(?:[.,]\d+)?\s*к?г(?!\p{L})/giu,
      ""
    );
  return /\d+\s*(шт|моделей|моделі|пач)/iu.test(withoutPackSizes);
};

test("piece counts per weight describe packaging, not inventory", () => {
  for (const size of [
    "На кілограм припадає 72 штуки",
    "По 64 штуки при массе 1 кг"
  ]) {
    assert.equal(hasStockCount(size), false);
    assert.equal(hasStockCount(`${size}. Залишилось 3 шт.`), true);
  }
  for (const stock of ["В наличии 72 штуки", "Є 5 пачок по 1 кг", "12 моделей"])
    assert.equal(hasStockCount(stock), true);
});

for (const locale of LOCALES)
  test(`${locale} selection texts name reachable products without promising stock counts`, () => {
    for (const landing of SELECTIONS) {
      const key = `${landing.section}/${landing.slug}`;
      const { selectionText } = getCatalogLandingMessages(
        messages[locale],
        landing.section,
        landing.slug
      );
      assert.equal(typeof selectionText, "string", key);
      assert.equal(hasStockCount(selectionText), false, key);
      const slugs = reachable(landing.section, landing.selection).map(
        ({ href }) => `-${href}-`
      );
      const names =
        selectionText
          .replace(/\s+\d+(?:[.,]\d+)?\s*(?:см|г|бал\p{L}*)(?!\p{L})/gu, " ")
          .match(/[A-Za-z][A-Za-z0-9]*(?: [A-Za-z0-9]+)*/g) ?? [];
      assert.ok(names.length > 0, key);
      for (const name of names) {
        const slug = `-${name.toLowerCase().replace(/ /g, "-")}-`;
        assert.ok(
          slugs.some((href) => href.includes(slug)),
          `${locale} ${key}: «${name}» is in no product the selection can show`
        );
      }
    }
  });

const showAvailable = (section, slug, soldOut) => {
  const { selection } = SELECTIONS.find(
    (page) => page.section === section && page.slug === slug
  );
  const { ids, fill } = selectionFilters(selection, {});
  const reserves = fill.and.find(({ odId }) => odId?.in).odId.in;
  const cards = (list) =>
    list
      .filter((id) => !soldOut.has(id))
      .map((odId) => ({ attributes: { odId } }));
  return new Set(
    orderSelection(ids, cards(ids), cards(reserves)).map(
      ({ attributes }) => attributes.odId
    )
  );
};

test("new selections append eligible reserves after the remaining picks", () => {
  for (const landing of SELECTIONS.filter(({ slug }) =>
    Object.hasOwn(NEW_CITY_COUNTS, slug)
  )) {
    const { ids, fill, picked } = selectionFilters(landing.selection, {});
    const reserves = fill.and.find((condition) => condition.odId?.in).odId.in;
    const key = landingPath(landing);
    assert.ok(reserves.length >= 2, key);
    assert.ok(
      fill.and.some((condition) => condition.numberOf?.gte === FILL_MIN_UNITS),
      key
    );
    assert.ok(
      picked.and.some((condition) => condition.numberOf?.gt === 0),
      key
    );
    const cards = (list) => list.map((odId) => ({ attributes: { odId } }));
    for (const eligible of [reserves, reserves.slice(1)]) {
      const shown = orderSelection(
        ids,
        cards(ids.slice(1).reverse()),
        cards(eligible)
      ).map(({ attributes }) => attributes.odId);
      assert.deepEqual(shown, [...ids.slice(1), eligible[0]], key);
      assert.equal(new Set(shown).size, ids.length, key);
    }
  }
});

test("hookah selections survive selling the last unit of five models together", () => {
  const soldOut = new Set(
    catalog.sections.hookah
      .filter(({ units }) => units === 1)
      .map(({ odId }) => odId)
  );
  const first = showAvailable("hookah", "ivano-frankivsk", soldOut);
  const second = showAvailable("hookah", "ternopil", soldOut);
  assert.ok(first.size >= MIN_SELECTION_SIZE);
  assert.ok(second.size >= MIN_SELECTION_SIZE);
  assert.ok(setJaccard(first, second) <= PRODUCT_LIMIT);
});

test("one missing pack is replaced by an eligible reserve", () => {
  const shown = showAvailable("swipe", "zhytomyr", new Set([140]));
  assert.equal(shown.size, 12);
  assert.ok(!shown.has(140));
  assert.ok(shown.has(160));
});

test("an exhausted reserve leaves a shorter selection", () => {
  const missing = new Set([140, 160, 712, 1415, 1414, 2300, 678, 1416]);
  const shown = showAvailable("swipe", "zhytomyr", missing);
  assert.equal(shown.size, 11);
  assert.equal(shown.intersection(missing).size, 0);
});

test("hookah selections remain distinct after replacing sold-out products", () => {
  const missing = new Set([
    750, 749, 782, 783, 800, 802, 803, 804, 892, 222, 891, 934, 887, 225, 882
  ]);
  const first = showAvailable("hookah", "khmelnytskyi", missing);
  const second = showAvailable("hookah", "rivne", missing);
  assert.ok(Math.min(first.size, second.size) >= MIN_SELECTION_SIZE);
  assert.ok(setJaccard(first, second) <= PRODUCT_LIMIT);
});

test("a selection keeps its own order, refills sold-out picks from the fill-up and never grows past its list", () => {
  const card = (odId) => ({ attributes: { odId } });
  const ids = (products) => products.map(({ attributes }) => attributes.odId);
  assert.deepEqual(
    ids(orderSelection([3, 1, 2], [card(2), card(1), card(3)])),
    [3, 1, 2]
  );
  assert.deepEqual(
    ids(
      orderSelection([3, 1, 2], [card(1), card(2)], [card(9), card(2), card(8)])
    ),
    [1, 2, 9]
  );
  assert.deepEqual(
    ids(orderSelection([3, 1], [card(7), card(1)], [card(5)])),
    [1, 5]
  );
  assert.deepEqual(ids(orderSelection([4], [], [])), []);
});
