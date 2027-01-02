import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { adviseUnless } from "./support/advisories.mjs";
import { isLiveRoute } from "./support/live-routes.mjs";
import { createLoader, src } from "./support/load-tsx.mjs";

const { BONG_TYPES, LANDINGS } = createLoader({})(
  resolve(src, "utils/catalog/bong.ts")
);

const LOCALES = ["uk", "ru"];
const messages = Object.fromEntries(
  LOCALES.map((locale) => [
    locale,
    JSON.parse(
      readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
    )
  ])
);

const PURPOSE = {
  uk: "для курильних сумішей і трав'яних зборів",
  ru: "для курительных смесей и травяных сборов"
};
const CITIES = {
  uk: [
    /Київ|Києв/,
    /Львів|Львов/,
    /Харків|Харков/,
    /Одес/,
    /Дніпр/,
    /Вінниц/,
    /Полтав/,
    /Запоріж/,
    /Чернігів|Чернігов/
  ],
  ru: [
    /Киев/,
    /Львов/,
    /Харьков/,
    /Одесс/,
    /Днепр/,
    /Винниц/,
    /Полтав/,
    /Запорож/,
    /Чернигов/
  ]
};
const BREADCRUMB_KEYS = ["bong", ...BONG_TYPES];
const CATEGORY_PAGES = ["hookah", "tobacco", "coal", "accessory", "bong"];
const TYPE_PAGE_CATEGORIES = ["coal", "accessory", "bong"];
const LONG_NAME = "A Forty Character Product Name For Tests";
const BRAND_NAME = "Brand Name Twenty Ch";
const LANDING_TYPES = [...new Set(LANDINGS.map(({ type }) => type))];
const landingSlugs = (type) =>
  LANDINGS.filter((landing) => landing.type === type).map(({ slug }) => slug);

const get = (node, path) =>
  path.split(".").reduce((value, key) => value?.[key], node);

const pages = (bong) => [
  { key: "Bong", own: "/bong", node: bong, faq: bong.Main.faq, min: 4, max: 6 },
  ...BONG_TYPES.map((type) => ({
    key: `Bong.Types.${type}`,
    own: `/bong/${type}`,
    node: bong.Types[type],
    faq: bong.Types[type].faq,
    min: 3,
    max: 5
  })),
  ...LANDINGS.map(({ type, slug }) => ({
    key: `Bong.Types.${type}.Landings.${slug}`,
    own: `/bong/${type}/${slug}`,
    node: bong.Types[type].Landings[slug],
    faq: bong.Types[type].Landings[slug].faq,
    min: 3,
    max: 5
  }))
];

const strings = (node, path = "") =>
  typeof node === "string"
    ? [[path, node]]
    : Object.entries(node ?? {}).flatMap(([key, value]) =>
        strings(value, path ? `${path}.${key}` : key)
      );

const metadataEntries = (bong) =>
  strings(bong, "Bong").filter(([path]) => /\.Metadata\.\w+$/.test(path));

const links = (text) =>
  [...text.matchAll(/(?<!!)\[[^\]\n]+\]\(([^)\s]+)\)/g)].map(
    ([, href]) => href
  );

const isAllowedFaqLink = (m, locale, href, own) => {
  if (!href.startsWith(`/${locale}/`) || href === `/${locale}${own}`)
    return false;
  if (!isLiveRoute(m, href)) return false;
  const segments = href.split("/").slice(2);
  if (segments.length === 3)
    return (
      own === `/${segments[0]}/${segments[1]}` &&
      LANDINGS.some(
        ({ type, slug }) => `bong/${type}/${slug}` === segments.join("/")
      )
    );
  if (segments.length === 1)
    return ["delivery-payment", ...CATEGORY_PAGES].includes(segments[0]);
  return segments.length === 2 && TYPE_PAGE_CATEGORIES.includes(segments[0]);
};

const withoutCities = (text, locale) =>
  CITIES[locale].reduce(
    (result, city) =>
      result.replace(
        new RegExp(`[\\p{L}'-]*(?:${city.source})[\\p{L}'-]*`, "gu"),
        ""
      ),
    text
  );

const deliveryAnswer = (faq, locale) =>
  faq
    .map(({ subtitle }) => subtitle)
    .find((text) => links(text).includes(`/${locale}/delivery-payment`));

test("a link needs an anchor and a closed bracket pair", () => {
  assert.deepEqual(links("Умови [доставки](/uk/delivery-payment)."), [
    "/uk/delivery-payment"
  ]);
  for (const broken of [
    "Умови доставки](/uk/delivery-payment).",
    "Умови [](/uk/delivery-payment).",
    "Умови ![доставки](/uk/delivery-payment)."
  ])
    assert.deepEqual(links(broken), [], broken);
});

test("a delivery answer is found by its link, whatever term it states", () => {
  const faq = (locale, term) => [
    { title: "?", subtitle: "Інше питання." },
    {
      title: "?",
      subtitle: `Посилка їде ${term}, умови на сторінці [доставки](/${locale}/delivery-payment).`
    }
  ];
  for (const [locale, term] of [
    ["uk", "протягом одного-двох днів"],
    ["uk", "1–2 дні"],
    ["ru", "в течение одного-двух дней"],
    ["ru", "1–2 дня"]
  ])
    assert.equal(
      deliveryAnswer(faq(locale, term), locale),
      faq(locale, term)[1].subtitle,
      term
    );
  assert.equal(deliveryAnswer(faq("uk", "завтра"), "ru"), undefined);
});

const bongTexts = (locale) => {
  const m = messages[locale];
  return [
    ...strings(m.Bong, "Bong"),
    ...BREADCRUMB_KEYS.map((key) => [`Breadcrumb.${key}`, m.Breadcrumb[key]]),
    ["Home.Main.faq.0.subtitle", m.Home.Main.faq[0].subtitle]
  ];
};

for (const locale of LOCALES) {
  const m = messages[locale];
  const bong = m.Bong;

  test(`${locale} bong keys read by the pages exist`, () => {
    for (const path of [
      "title",
      "Metadata.title",
      "Metadata.description",
      "Metadata.titleWithPrice",
      "Metadata.descriptionWithPrice",
      "Main.title"
    ]) {
      const value = get(bong, path);
      assert.equal(typeof value, "string", path);
      assert.ok(value.trim().length > 0, path);
    }
    assert.deepEqual(Object.keys(bong.Types), [...BONG_TYPES]);
    assert.deepEqual(LANDING_TYPES, ["bonhy", "trubky"]);
    for (const type of BONG_TYPES)
      assert.deepEqual(
        Object.keys(bong.Types[type].Landings ?? {}),
        landingSlugs(type),
        type
      );
    for (const { key, node, faq, min, max } of pages(bong)) {
      for (const path of ["title", "Metadata.title", "Metadata.description"]) {
        const value = get(node, path);
        assert.equal(typeof value, "string", `${key}.${path}`);
        assert.ok(value.trim().length > 0, `${key}.${path}`);
      }
      assert.ok(Array.isArray(faq) && faq.length > 0, `${locale} ${key} FAQ`);
      adviseUnless(
        faq.length >= min && faq.length <= max,
        "faq-size",
        `${locale} ${key === "Bong" ? "Bong.Main" : key}`,
        `${faq.length} questions (guide: ${min}–${max})`
      );
      for (const item of faq) {
        assert.ok(item.title?.trim(), `${key} FAQ title`);
        assert.ok(item.subtitle?.trim(), `${key} FAQ answer`);
      }
    }
    for (const { type, slug } of LANDINGS) {
      const { name } = bong.Types[type].Landings[slug];
      assert.ok(name?.trim() && name.length <= 24, `${type}/${slug} name`);
    }
    for (const type of BONG_TYPES) {
      assert.match(bong.Types[type].Brands.description, /\{name\}/, type);
      assert.match(bong.Types[type].Brands.title, /\{name\}/, type);
      assert.match(bong.Types[type].Brands.Metadata.title, /\{name\}/, type);
      assert.ok(m.Breadcrumb[type]?.trim(), `Breadcrumb.${type}`);
    }
    assert.ok(m.Breadcrumb.bong?.trim());
  });

  test(`${locale} bong metadata fits search result limits`, () => {
    for (const [path, raw] of metadataEntries(bong)) {
      const isTitle = /\.title\w*$/.test(path);
      const value = raw
        .replace("{price}", "99999")
        .replace("{name}", isTitle ? "" : LONG_NAME);
      assert.ok(
        value.length <= (isTitle ? 65 : 160),
        `${path}: ${value.length}`
      );
    }
    for (const key of ["titleWithPrice", "descriptionWithPrice"])
      assert.match(bong.Metadata[key], /\{price\}/, key);
    for (const type of BONG_TYPES) {
      const { Brands } = bong.Types[type];
      const description = Brands.description.replace("{name}", BRAND_NAME);
      assert.ok(description.length <= 160, `${type} brand description`);
      const title = Brands.Metadata.title.replace("{name}", BRAND_NAME);
      assert.ok(title.length <= 65, `${type} brand title: ${title.length}`);
      assert.notEqual(title, Brands.title.replace("{name}", BRAND_NAME), type);
    }
  });

  test(`${locale} bong headings, titles and answers are unique`, () => {
    const all = pages(bong);
    for (const { key, node } of all)
      assert.notEqual(node.Metadata.title, node.title, key);
    const titles = metadataEntries(bong)
      .filter(([path]) => path.endsWith(".Metadata.title"))
      .map(([, value]) => value);
    assert.equal(new Set(titles).size, titles.length, "Metadata.title");
    const descriptions = metadataEntries(bong)
      .filter(([path]) => path.endsWith(".Metadata.description"))
      .map(([, value]) => value);
    assert.equal(
      new Set(descriptions).size,
      descriptions.length,
      "Metadata.description"
    );
    const headings = all.map(({ node }) => node.title);
    assert.equal(new Set(headings).size, headings.length, "H1");
    const questions = all.flatMap(({ faq }) => faq.map(({ title }) => title));
    assert.equal(new Set(questions).size, questions.length, "FAQ titles");
    const answers = all.flatMap(({ faq }) =>
      faq.map(({ subtitle }) => subtitle)
    );
    assert.equal(new Set(answers).size, answers.length, "FAQ answers");
  });

  test(`${locale} bong texts follow the wording rules`, () => {
    for (const [path, value] of bongTexts(locale)) {
      if (locale === "ru") assert.doesNotMatch(value, /[іїєґІЇЄҐ]/, path);
      if (locale === "uk") {
        assert.doesNotMatch(value, /табак/i, path);
        assert.doesNotMatch(value, /[ыэъёЫЭЪЁ]/, path);
      }
      assert.doesNotMatch(value, /storm/i, path);
      assert.doesNotMatch(value, /\d+\s*(грн|₴)/, path);
      assert.doesNotMatch(value, /в наявності|в наличии/i, path);
    }
  });

  test(`${locale} bong FAQs link only category, type, own landing and delivery pages`, () => {
    for (const { key, own, faq } of pages(bong))
      for (const { subtitle } of faq)
        for (const href of links(subtitle))
          assert.ok(isAllowedFaqLink(m, locale, href, own), `${key}: ${href}`);
  });

  test(`${locale} type FAQs and the bong guide link every landing that lists products`, () => {
    // No ceramic bong is on sale yet, so its landing stays unlinked and noindex.
    const unlinked = new Set(["bonhy/keramichni"]);
    for (const type of LANDING_TYPES) {
      const { faq, sections } = bong.Types[type];
      const faqLinks = faq.flatMap(({ subtitle }) => links(subtitle));
      const prefix = `/${locale}/bong/${type}/`;
      const linked = faqLinks.filter((href) => href.startsWith(prefix));
      if (type === "bonhy") {
        assert.ok(
          faqLinks.length >= 2 && faqLinks.length <= 5,
          "FAQ link count"
        );
        assert.deepEqual(linked, [`${prefix}vodnyky`]);
        const guideLinks = sections.flatMap(({ paragraphs }) =>
          paragraphs.flatMap(links)
        );
        for (const href of guideLinks) {
          if (!href.startsWith(prefix)) continue;
          const slug = href.slice(prefix.length);
          if (slug !== "kyiv" && !slug.includes("/")) linked.push(href);
        }
        assert.equal(linked.length, 8);
      }
      assert.deepEqual(
        [...new Set(linked)].sort(),
        landingSlugs(type)
          .filter((slug) => !unlinked.has(`${type}/${slug}`))
          .map((slug) => `/${locale}/bong/${type}/${slug}`)
          .sort(),
        type
      );
    }
  });

  test(`${locale} hub and type FAQs answer delivery, each worded differently`, () => {
    const answers = pages(bong)
      .filter(({ key }) => !key.includes(".Landings."))
      .map(({ key, faq }) => {
        const answer = deliveryAnswer(faq, locale);
        assert.ok(answer, `${key} has no delivery answer`);
        return answer;
      });
    assert.equal(answers.length, 1 + BONG_TYPES.length);
    const wordings = answers.map((answer) => withoutCities(answer, locale));
    assert.equal(new Set(wordings).size, wordings.length);
  });

  test(`${locale} hub, bong type and landing FAQs state the age limit and purpose`, () => {
    for (const { key, faq } of pages(bong).filter(
      ({ key }) =>
        key === "Bong" ||
        key.startsWith("Bong.Types.bonhy") ||
        key.includes(".Landings.")
    )) {
      const text = faq.map(({ subtitle }) => subtitle).join(" ");
      assert.match(text, /18 (років|лет)/, key);
      assert.ok(text.includes(PURPOSE[locale]), `${key} purpose`);
    }
  });

  test(`${locale} the bong menu item mirrors the breadcrumb names`, () => {
    const item = m.Nav.menu.find(({ link }) => link === "/bong");
    assert.deepEqual(item, {
      name: m.Breadcrumb.bong,
      link: "/bong",
      list: BONG_TYPES.map((type) => ({
        name: m.Breadcrumb[type],
        link: `/bong/${type}`,
        ...(type === "trubky" && {
          list: landingSlugs(type).map((slug) => ({
            name: bong.Types[type].Landings[slug].name,
            link: `/bong/${type}/${slug}`
          }))
        })
      }))
    });
    assert.equal(m.Nav.menu.at(-3), item);
    assert.equal(m.Nav.menu.at(-4).link, "/accessory");
  });

  test(`${locale} home FAQ names the bong section`, () => {
    assert.ok(
      links(m.Home.Main.faq[0].subtitle).includes(`/${locale}/bong`),
      m.Home.Main.faq[0].subtitle
    );
  });
}

test("bong FAQ link guard rejects foreign landings, brands, other locales and self links", () => {
  const m = messages.uk;
  for (const [href, own] of [
    ["/uk/bong/bonhy/sklyani", "/bong"],
    ["/uk/bong/trubky/sklyani", "/bong/bonhy"],
    ["/uk/bong/bonhy/sklyani", "/bong/bonhy/akrylovi"],
    ["/uk/bong/bonhy/unknown", "/bong/bonhy"],
    ["/uk/hookah/gramm", "/bong"],
    ["/uk/accessory/chasha/lavart", "/bong"],
    ["/uk/coal/kokosove/ignis", "/bong"],
    ["/ru/bong/bonhy", "/bong"],
    ["/uk/bong/bonhy", "/bong/bonhy"],
    ["/uk/bong/unknown-type", "/bong"],
    ["/uk/blog/shcho-take-kalaud", "/bong"],
    ["/uk", "/bong"]
  ])
    assert.equal(isAllowedFaqLink(m, "uk", href, own), false, href);
  for (const href of [
    "/uk/bong",
    "/uk/bong/sitky",
    "/uk/accessory/chasha",
    "/uk/coal/kokosove",
    "/uk/accessory",
    "/uk/delivery-payment",
    "/uk/bong/bonhy/sklyani"
  ])
    assert.equal(isAllowedFaqLink(m, "uk", href, "/bong/bonhy"), true, href);
});

test("uk and ru bong texts are written separately", () => {
  const ru = new Map(strings(messages.ru.Bong, "Bong"));
  const compared = strings(messages.uk.Bong, "Bong").filter(([path]) =>
    /(\.Metadata\.\w+|\.title|\.subtitle)$/.test(path)
  );
  assert.ok(compared.length > 150);
  // The bongs brand heading is spelled the same in both languages.
  const sameInBoth = new Set(["Bong.Types.bonhy.Brands.title"]);
  for (const [path, uk] of compared) {
    assert.equal(typeof ru.get(path), "string", path);
    if (sameInBoth.has(path)) assert.equal(ru.get(path), uk, path);
    else assert.notEqual(ru.get(path), uk, path);
  }
});
