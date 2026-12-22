import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { advise, adviseUnless } from "./support/advisories.mjs";
import { linkDensityAdvice } from "./support/link-norm.mjs";
import { isLiveRoute } from "./support/live-routes.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

globalThis.AsyncLocalStorage ??= AsyncLocalStorage;
const { createTranslator } = appRequire("next-intl");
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

const { parseFaqText } = createLoader({})(resolve(src, "utils/faqText.ts"));
const { fillSectionPrices, hasPriceSlots } = createLoader({})(
  resolve(src, "utils/catalog/textPrices.ts")
);

const PAGES = {
  bonhy: {
    own: "bong/bonhy",
    entry: (m) => m.Bong.Types.bonhy,
    words: [500, 950]
  },
  chasha: {
    own: "accessory/chasha",
    entry: (m) => m.Accessory.Types.chasha,
    words: [450, 600]
  },
  tobacco: { own: "tobacco", entry: (m) => m.Tobacco.Main, words: [400, 500] },
  kalaudi: {
    own: "accessory/kalaudi",
    entry: (m) => m.Accessory.Types.kalaudi,
    words: [400, 550]
  },
  kolbi: {
    own: "accessory/kolbi",
    entry: (m) => m.Accessory.Types.kolbi,
    words: [400, 550]
  },
  shlangi: {
    own: "accessory/shlangi",
    entry: (m) => m.Accessory.Types.shlangi,
    words: [300, 450]
  },
  mundshtuki: {
    own: "accessory/mundshtuki",
    entry: (m) => m.Accessory.Types.mundshtuki,
    words: [300, 450]
  },
  kokosove: {
    own: "coal/kokosove",
    entry: (m) => m.Coal.Types.kokosove,
    words: [300, 450]
  }
};
const KEYS = Object.keys(PAGES);
const HUBS = ["tobacco", "hookah", "coal"];

const BONG_HEADINGS = {
  uk: [
    "Купити бонг у Києві та Україні",
    "Ціни на бонги",
    "Як вибрати висоту і матеріал",
    "Форма колби: пряма, бікер, баблер і міні",
    "Шипи для льоду і прекулер",
    "Діаметр колби і догляд"
  ],
  ru: [
    "Купить бонг в Киеве и Украине",
    "Цены на бонги",
    "Как выбрать высоту и материал",
    "Форма колбы: прямая, бикер, баблер и мини",
    "Шипы для льда и прекулер",
    "Диаметр колбы и уход"
  ]
};
// Pinned legal wording that the bong text and its FAQ both have to carry.
const BONG_PURPOSE = {
  uk: "для курильних сумішей і трав'яних зборів",
  ru: "для курительных смесей и травяных сборов"
};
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
const FACT_CHECK = {
  uk: [/самовивіз/i, /в день замовлення/i, /безкоштовн(а|у|ою) доставк/i],
  ru: [/самовывоз/i, /в день заказа/i, /бесплатн(ая|ую|ой) доставк/i]
};
const BANNED = {
  uk: [
    /широкий асортимент/i,
    /ідеальн/i,
    /за доступною ціною/i,
    /безпечн|нешкідлив|корисн|здоров/i
  ],
  ru: [
    /широкий ассортимент/i,
    /идеальн/i,
    /по доступной цене/i,
    /безопасн|безвредн|полезн|здоров/i
  ]
};
const CATALOG_NAMESPACES = [
  "Hookah",
  "Coal",
  "Tobacco",
  "Accessory",
  "Bong",
  "CityLandings"
];

const plain = (text) => text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
const priced = (text) => text.replace(/\{(min|max)\}/g, "1000");
const paragraphsOf = (sections) =>
  sections.flatMap(({ paragraphs }) => paragraphs.map(priced));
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
const linksOf = (sections, locale) =>
  paragraphsOf(sections).flatMap((text) => hrefs(text, locale));
const sentencesOf = (texts) =>
  texts.flatMap((text) => plain(text).split(/(?<=[.:;?!])\s+/));
const wordsOf = (text) =>
  plain(text)
    .toLowerCase()
    .replace(/[’ʼ`]/g, "'")
    .match(/[\p{L}\p{N}']+/gu) ?? [];
const phrasesOf = (texts, size = 6) =>
  new Set(
    texts.flatMap((text) => {
      const words = wordsOf(text);
      return words
        .slice(0, Math.max(words.length - size + 1, 0))
        .map((_, index) => words.slice(index, index + size).join(" "));
    })
  );
const sectionText = (sections) =>
  sections.flatMap(({ title, paragraphs }) => [
    ...(title ? [title] : []),
    ...paragraphs
  ]);

// Every other text block a catalog page renders from messages.
const otherCatalogTexts = (m, ownPath) => {
  const found = [];
  const walk = (node, path) => {
    if (!node || typeof node !== "object" || Array.isArray(node)) return;
    for (const [key, value] of Object.entries(node)) {
      const at = `${path}.${key}`;
      if ((key === "sections" || key === "delivery") && Array.isArray(value)) {
        if (at !== ownPath) found.push({ path: at, texts: sectionText(value) });
      } else walk(value, at);
    }
  };
  for (const namespace of CATALOG_NAMESPACES) walk(m[namespace], namespace);
  return found;
};
const sectionsPath = {
  bonhy: "Bong.Types.bonhy.sections",
  chasha: "Accessory.Types.chasha.sections",
  tobacco: "Tobacco.Main.sections",
  kalaudi: "Accessory.Types.kalaudi.sections",
  kolbi: "Accessory.Types.kolbi.sections",
  shlangi: "Accessory.Types.shlangi.sections",
  mundshtuki: "Accessory.Types.mundshtuki.sections",
  kokosove: "Coal.Types.kokosove.sections"
};

for (const locale of LOCALES) {
  const m = messages[locale];

  test(`bong, bowl and mixes texts open with an untitled intro in ${locale}`, () => {
    for (const key of KEYS) {
      const { sections } = PAGES[key].entry(m);
      assert.ok(Array.isArray(sections) && sections.length >= 3, key);
      const [intro, ...titled] = sections;
      assert.equal(intro.title, undefined, `${key} intro`);
      for (const { title, paragraphs } of titled) {
        assert.ok(title?.trim() && !title.includes("]("), key);
        assert.ok(paragraphs.length >= 1, `${key}: ${title}`);
      }
      const words = wordCount(paragraphsOf(sections));
      const [min, max] = PAGES[key].words;
      assert.ok(words > 0, `${locale} ${sectionsPath[key]} text`);
      adviseUnless(
        words >= min && words <= max,
        "text-length",
        `${locale} ${sectionsPath[key]}`,
        `${words} words (guide: ${min}–${max})`
      );
    }
    const bong = m.Bong.Types.bonhy.sections;
    const intro = wordCount(paragraphsOf([bong[0]]));
    assert.ok(intro > 0, `${locale} Bong.Types.bonhy intro text`);
    adviseUnless(
      intro >= 60 && intro <= 90,
      "text-length",
      `${locale} Bong.Types.bonhy intro`,
      `${intro} words (guide: 60–90)`
    );
    assert.deepEqual(
      bong.slice(1).map(({ title }) => title),
      BONG_HEADINGS[locale]
    );
  });

  test(`bong, bowl and mixes text links are live, local and distinct in ${locale}`, () => {
    for (const key of KEYS) {
      const { sections } = PAGES[key].entry(m);
      const links = linksOf(sections, locale);
      const words = wordCount(paragraphsOf(sections));
      assert.equal(new Set(links).size, links.length, `${key} repeats a link`);
      const detail = linkDensityAdvice(words, links.length);
      if (detail)
        advise("link-density", `${locale} ${sectionsPath[key]}`, detail);
      for (const href of links) {
        assert.match(href, new RegExp(`^/${locale}/`), `${key}: ${href}`);
        assert.ok(isLiveRoute(m, href), `${key}: ${href} is not live`);
        assert.notEqual(href, `/${locale}/${PAGES[key].own}`, key);
      }
      for (const text of paragraphsOf(sections))
        for (const part of parseFaqText(text, locale).flat())
          if (typeof part === "string")
            assert.doesNotMatch(part, /\]\(/, `${key}: unparsed link`);
    }
  });

  test(`hub texts name delivery cities in one sentence each, type texts in none, and all link delivery in ${locale}`, () => {
    const sentences = [];
    const pages = [
      ...KEYS.map((key) => ({ key, sections: PAGES[key].entry(m).sections })),
      { key: "hookah", sections: m.Hookah.Main.sections },
      { key: "coal", sections: m.Coal.Main.sections }
    ];
    for (const { key, sections } of pages) {
      const texts = paragraphsOf(sections);
      if (KEYS.includes(key))
        assert.ok(
          linksOf(sections, locale).includes(`/${locale}/delivery-payment`),
          key
        );
      const listing = sentencesOf(texts).filter(
        (part) => CITIES[locale].filter((city) => city.test(part)).length >= 4
      );
      if (HUBS.includes(key)) {
        assert.equal(listing.length, 1, key);
        sentences.push(...listing);
      } else assert.deepEqual(listing, [], key);
    }
    assert.equal(new Set(sentences).size, sentences.length);
  });

  test(`bong, bowl and mixes texts share no 6-word phrase with other catalog texts in ${locale}`, () => {
    for (const key of KEYS) {
      const own = phrasesOf(sectionText(PAGES[key].entry(m).sections));
      for (const { path, texts } of otherCatalogTexts(m, sectionsPath[key])) {
        const shared = [...phrasesOf(texts)].filter((phrase) =>
          own.has(phrase)
        );
        assert.deepEqual(shared, [], `${key} / ${path}`);
      }
    }
  });

  test(`bong, bowl and mixes texts share no 6-word phrase with their own FAQ in ${locale}`, () => {
    for (const key of KEYS) {
      const { sections, faq } = PAGES[key].entry(m);
      const unpinned = (texts) =>
        texts.map((text) => plain(text).replaceAll(BONG_PURPOSE[locale], " "));
      const own = phrasesOf(unpinned(sectionText(sections)));
      const shared = [
        ...phrasesOf(
          unpinned(faq.flatMap(({ title, subtitle }) => [title, subtitle]))
        )
      ].filter((phrase) => own.has(phrase));
      assert.deepEqual(shared, [], key);
    }
  });

  test(`bong, bowl and mixes texts quote prices only through the catalog range in ${locale}`, () => {
    for (const key of KEYS) {
      const texts = sectionText(PAGES[key].entry(m).sections);
      for (const text of texts) {
        assert.doesNotMatch(text, /\d\s*(грн|₴)/, `${key}: ${text}`);
        for (const [slot] of text.matchAll(/\{\w+\}/g))
          assert.match(slot, /^\{(min|max)\}$/, `${key}: ${slot}`);
      }
    }
    assert.ok(hasPriceSlots(m.Bong.Types.bonhy.sections));
    assert.ok(hasPriceSlots(m.Accessory.Types.chasha.sections));
    assert.ok(!hasPriceSlots(m.Tobacco.Main.sections));
    for (const key of ["kalaudi", "kolbi", "shlangi", "mundshtuki", "kokosove"])
      assert.ok(hasPriceSlots(PAGES[key].entry(m).sections), key);
  });

  test(`bong, bowl and mixes texts follow the wording rules in ${locale}`, () => {
    for (const key of KEYS) {
      const { sections, faq } = PAGES[key].entry(m);
      const texts = [
        ...sectionText(sections),
        ...faq.flatMap(({ title, subtitle }) => [title, subtitle])
      ];
      for (const text of texts) {
        if (locale === "ru")
          assert.doesNotMatch(text, /[іїєґІЇЄҐ]/, `${key}: ${text}`);
        else assert.doesNotMatch(text, /[ыэъёЫЭЪЁ]/, `${key}: ${text}`);
        const flat = plain(text);
        for (const pattern of BANNED[locale])
          assert.doesNotMatch(flat, pattern, `${key}: ${text}`);
        for (const pattern of FACT_CHECK[locale]) {
          const match = flat.match(pattern);
          if (match)
            advise(
              "fact-check",
              `${locale} ${sectionsPath[key]} and FAQ`,
              match[0]
            );
        }
      }
    }
    const bong = plain(sectionText(m.Bong.Types.bonhy.sections).join(" "));
    assert.ok(bong.includes(BONG_PURPOSE[locale]));
    assert.match(bong, /18 (років|лет)/);
  });

  test(`the bowl text uses the bowl synonym the language allows in ${locale}`, () => {
    const text = plain(
      sectionText(m.Accessory.Types.chasha.sections).join(" ")
    ).toLowerCase();
    if (locale === "uk") assert.match(text, /головка для кальяну/);
    else {
      assert.doesNotMatch(text, /головк/);
      assert.match(text, /чашка для кальяна/);
    }
    for (const word of locale === "uk"
      ? [/глин/, /глазур/, /силікон/, /фанел/, /класи/, /турк/]
      : [/глин/, /глазур/, /силикон/, /фанел/, /класси/, /турк/])
      assert.match(text, word);
  });

  test(`the mixes text names the searched phrases and its FAQ answers whether plain tobacco is sold in ${locale}`, () => {
    const { sections, faq } = m.Tobacco.Main;
    const text = plain(sectionText(sections).join(" ")).toLowerCase();
    const phrases =
      locale === "uk"
        ? [
            /купити тютюн для кальяну/,
            /заправки для кальяну/,
            /суміші для кальяну/
          ]
        : [/купить табак (на кальян|для кальяна)/, /заправки для кальяна/];
    for (const phrase of phrases) assert.match(text, phrase);
    assert.match(text, /swipe/);
    assert.match(text, /18 (років|лет)/);
    assert.ok(
      Array.isArray(faq) && faq.length > 0,
      `${locale} Tobacco.Main FAQ`
    );
    adviseUnless(
      faq.length >= 5 && faq.length <= 7,
      "faq-size",
      `${locale} Tobacco.Main`,
      `${faq.length} questions (guide: 5–7)`
    );
    const honest = faq.find(
      ({ title }) =>
        title ===
        { uk: "Чи є звичайний тютюн?", ru: "Есть ли обычный табак?" }[locale]
    );
    assert.ok(honest);
    assert.match(honest.subtitle, locale === "uk" ? /^Ні\./ : /^Нет\./);
  });
}

test("uk and ru bong, bowl and mixes texts share one structure and one set of links", () => {
  const shape = (locale) =>
    KEYS.map((key) => {
      const { sections, faq } = PAGES[key].entry(messages[locale]);
      return [
        key,
        sections.map(({ title, paragraphs }) => [
          Boolean(title),
          paragraphs.map((text) => [
            [...text.matchAll(/\{\w+\}/g)].map(([slot]) => slot),
            hrefs(priced(text), locale).map((href) =>
              href.replace(`/${locale}/`, "/")
            )
          ])
        ]),
        faq.map(({ subtitle }) =>
          hrefs(subtitle, locale).map((href) =>
            href.replace(`/${locale}/`, "/")
          )
        )
      ];
    });
  assert.deepEqual(shape("ru"), shape("uk"));
});

test("a paragraph quoting prices is filled from the catalog or left out when a slot it uses has no value", () => {
  const sections = [
    { paragraphs: ["Intro."] },
    { title: "Prices", paragraphs: ["From {min} to {max} UAH.", "Tiers."] },
    { title: "Only prices", paragraphs: ["Cheapest is {min} UAH."] }
  ];
  assert.ok(hasPriceSlots(sections));
  assert.ok(!hasPriceSlots([sections[0]]));
  assert.deepEqual(fillSectionPrices(sections, { min: 160.9, max: 6820.4 }), [
    { paragraphs: ["Intro."] },
    { title: "Prices", paragraphs: ["From 160 to 6820 UAH.", "Tiers."] },
    { title: "Only prices", paragraphs: ["Cheapest is 160 UAH."] }
  ]);
  assert.deepEqual(fillSectionPrices(sections, null), [
    { paragraphs: ["Intro."] },
    { title: "Prices", paragraphs: ["Tiers."] }
  ]);
  for (const range of [
    { min: 100.7, max: null },
    { min: 100, max: 100 }
  ])
    assert.deepEqual(fillSectionPrices(sections, range), [
      { paragraphs: ["Intro."] },
      { title: "Prices", paragraphs: ["Tiers."] },
      { title: "Only prices", paragraphs: ["Cheapest is 100 UAH."] }
    ]);
});

const Head = () => null;
const Breadcrumb = () => null;
const SectionFAQ = () => null;
const SectionText = () => null;
const ProductsPage = () => null;

const loadTypePage = (path) =>
  createLoader({
    "@/componets/molecules/Head": { Head },
    "@/componets/molecules/Breadcrumb": { Breadcrumb },
    "@/componets/organisms/SectionFAQ": { SectionFAQ },
    "@/componets/organisms/SectionText": { SectionText },
    "@/componets/pages/ProductsPage": { ProductsPage },
    "next-intl/server": {
      getMessages: async ({ locale }) => messages[locale],
      getTranslations: async ({ locale, namespace }) =>
        createTranslator({ locale, namespace, messages: messages[locale] })
    },
    "@/lib/listingFilter": {
      listingFilterMissing: async () => false,
      listingFilterPage: async ({ page }) => page
    },
    "@/lib/landingCityLinks": { listingCityMenu: async () => undefined },
    "@/lib/subtypes": { subtypeChips: async () => [] },
    "@/lib/productList": {
      canonicalListPage: () => 1,
      getInitialProductList: async () => null
    },
    "@/lib/server": {
      cachedQuery: async () => ({
        data: {
          cheapest: { data: [{ attributes: { price: 160, discount: 0 } }] },
          discounted: { data: [] },
          priciest: { data: [{ attributes: { price: 6820, discount: 0 } }] },
          priciestDiscounted: { data: [] }
        }
      }),
      getCachedQuery: async () => ({
        loading: false,
        data: { brands: { data: [] } }
      })
    }
  })(resolve(src, "app/[locale]", path, "page.tsx"));

const findAll = (tree, type) =>
  [tree.props.children]
    .flat(Infinity)
    .filter(Boolean)
    .filter((element) => element.type === type);

for (const locale of LOCALES) {
  test(`bong, accessory and coal type pages render their own text with catalog prices and only when it exists in ${locale}`, async () => {
    for (const [path, type, own] of [
      ["bong/[type]", "bonhy", messages[locale].Bong.Types.bonhy.sections],
      [
        "accessory/[type]",
        "chasha",
        messages[locale].Accessory.Types.chasha.sections
      ],
      [
        "accessory/[type]",
        "kolbi",
        messages[locale].Accessory.Types.kolbi.sections
      ],
      [
        "accessory/[type]",
        "kalaudi",
        messages[locale].Accessory.Types.kalaudi.sections
      ],
      [
        "coal/[type]",
        "kokosove",
        messages[locale].Coal.Types.kokosove.sections
      ],
      ["bong/[type]", "sitky", undefined],
      ["accessory/[type]", "ushhilnyuvachi", undefined]
    ]) {
      const tree = await loadTypePage(path).default({
        params: { locale, type },
        searchParams: {}
      });
      const texts = findAll(tree, SectionText);
      assert.equal(texts.length, 1, type);
      const { sections } = texts[0].props;
      if (!own) {
        assert.deepEqual(sections, [], type);
        continue;
      }
      assert.deepEqual(
        sections,
        fillSectionPrices(own, { min: 160, max: 6820 }),
        type
      );
      const text = sections.flatMap(({ paragraphs }) => paragraphs).join(" ");
      assert.doesNotMatch(text, /\{\w+\}/, type);
      assert.match(text, /(?<!\d)160(?!\d)/, type);
      const kinds = [tree.props.children]
        .flat(Infinity)
        .filter(Boolean)
        .map(({ type: kind }) => kind);
      assert.ok(
        kinds.indexOf(ProductsPage) < kinds.indexOf(SectionText) &&
          kinds.indexOf(SectionText) < kinds.indexOf(SectionFAQ),
        type
      );
    }
  });
}

test("the accessory hub text links every live accessory type once in both languages", () => {
  for (const locale of LOCALES) {
    const m = messages[locale];
    const links = linksOf(m.Accessory.Main.sections, locale);
    assert.equal(new Set(links).size, links.length, locale);
    const types = Object.keys(m.Accessory.Types)
      .map((type) => `/${locale}/accessory/${type}`)
      .filter((href) => isLiveRoute(m, href));
    assert.ok(types.length >= 15, `${locale}: ${types.length} types`);
    assert.deepEqual(
      types.filter((href) => !links.includes(href)),
      [],
      locale
    );
    for (const href of links) assert.ok(isLiveRoute(m, href), href);
  }
});

test("SectionText renders an untitled intro without a heading", () => {
  const { SectionText: RealSectionText } = createLoader({
    "next/link": ({ href, className, children }) =>
      createElement("a", { href, className }, children)
  })(resolve(src, "componets/organisms/SectionText/index.tsx"));
  const markup = renderToStaticMarkup(
    createElement(RealSectionText, {
      locale: "uk",
      sections: [
        { paragraphs: ["Intro with [bongs](/bong)."] },
        { title: "Prices", paragraphs: ["Tiers."] }
      ]
    })
  );
  assert.equal(markup.match(/<h2[^>]*>/g).length, 1);
  assert.match(markup, /<p[^>]*>Intro with <a href="\/uk\/bong"/);
  assert.ok(markup.indexOf("Intro") < markup.indexOf("<h2"));
});
