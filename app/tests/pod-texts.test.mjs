import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { adviseDetails, adviseUnless } from "./support/advisories.mjs";
import { AGE_LINE } from "./support/age-line.mjs";
import { linkDensityAdvice } from "./support/link-norm.mjs";
import { isLiveRoute } from "./support/live-routes.mjs";
import { createLoader, src } from "./support/load-tsx.mjs";

const { CITY_SLUGS } = createLoader({})(
  resolve(src, "utils/catalog/catalogLandings.ts")
);
const LOCALES = ["uk", "ru"];
const POD_TYPES = ["pod-systemy", "kartrydzhi"];
const messages = Object.fromEntries(
  LOCALES.map((locale) => [
    locale,
    JSON.parse(
      readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
    )
  ])
);

const PRICE = "99999";
const NAME = "Под-система Elf Bar ELFX";
// Longest product names of the launch assortment, `<type> <brand> <model> <colour>`.
const LONGEST_PRODUCT_NAME = {
  uk: "Под-система Vaporesso Eco Nano Pro сріблястий",
  ru: "Под-система Vaporesso Eco Nano Pro серебристый"
};
const FORBIDDEN =
  /купите|купіть|купи(?![а-яёіїєґ])|замовляй|купуй|знижк|скидк|акці|акци|хіт|хит|найкращ|лучш|вигідн|выгодн|шкод|вред|здоров|дешев|бонус|безпечн|безопасн|недорог|закажи|заказывай|замов(?![а-яёіїєґ])|замовте|придбай|покупай/i;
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
const SYNONYMS = [
  /(?<!\p{L})под(?:а|у|ом|і|ів|ам|ами|ах|ы|ов|е)?(?![\p{L}-])/iu,
  /(?<!\p{L})подік/iu,
  /(?<!\p{L})подик/iu,
  /(?<!\p{L})под-систем/iu,
  /(?<!\p{L})pod(?!\p{L})/iu
];

const get = (node, path) =>
  path.split(".").reduce((value, key) => value?.[key], node);

const strings = (node, path = "") =>
  typeof node === "string"
    ? [[path, node]]
    : Object.entries(node ?? {}).flatMap(([key, value]) =>
        strings(value, path ? `${path}.${key}` : key)
      );

const links = (text) =>
  [...text.matchAll(/\]\(([^)]+)\)/g)].map(([, href]) => href);

const fill = (text) => text.replace("{price}", PRICE).replace("{name}", NAME);

const withoutCities = (text, locale) =>
  CITIES[locale].reduce(
    (result, city) =>
      result.replace(
        new RegExp(`[\\p{L}'-]*(?:${city.source})[\\p{L}'-]*`, "gu"),
        ""
      ),
    text
  );

const pages = (pod) => [
  {
    key: "Pod",
    own: "/pod",
    title: pod?.title,
    headings: [pod?.title, pod?.Main?.title],
    metadata: pod?.Metadata,
    faq: pod?.Main?.faq,
    texts: strings({
      title: pod?.title,
      Metadata: pod?.Metadata,
      Main: pod?.Main
    }),
    min: 5,
    max: 6
  },
  ...POD_TYPES.map((type) => {
    const node = pod?.Types?.[type];
    return {
      key: `Pod.Types.${type}`,
      own: `/pod/${type}`,
      title: node?.title,
      headings: [node?.title],
      metadata: node?.Metadata,
      faq: node?.faq,
      texts: strings({
        title: node?.title,
        Metadata: node?.Metadata,
        faq: node?.faq
      }),
      min: 3,
      max: 5
    };
  })
];

const pageTexts = (pod) =>
  strings(pod, "Pod").filter(([path]) => !path.startsWith("Pod.Specs."));

for (const locale of LOCALES) {
  const m = messages[locale];
  const pod = m.Pod;

  test(`${locale} pod keys read by the pages exist`, () => {
    const required = [
      "title",
      "Metadata.title",
      "Metadata.description",
      "Main.title",
      "Product.Metadata.title",
      "Product.Metadata.description",
      ...POD_TYPES.flatMap((type) =>
        [
          "title",
          "Metadata.title",
          "Metadata.description",
          "Brands.title",
          "Brands.Metadata.title",
          "Brands.Metadata.description",
          "Brands.description"
        ].map((path) => `Types.${type}.${path}`)
      )
    ];
    for (const path of required) {
      const value = get(pod, path);
      assert.equal(typeof value, "string", `Pod.${path}`);
      assert.ok(value.trim().length > 0, `Pod.${path}`);
    }
    assert.deepEqual(Object.keys(pod.Types).sort(), [...POD_TYPES].sort());
    for (const { key, faq, min, max } of pages(pod)) {
      assert.ok(Array.isArray(faq) && faq.length > 0, `${locale} ${key} FAQ`);
      adviseUnless(
        faq.length >= min && faq.length <= max,
        "faq-size",
        `${locale} ${key === "Pod" ? "Pod.Main" : key}`,
        `${faq.length} questions (guide: ${min}–${max})`
      );
      for (const item of faq) {
        assert.ok(item.title?.trim(), `${key} FAQ title`);
        assert.ok(item.subtitle?.trim(), `${key} FAQ answer`);
      }
    }
    const uk = locale === "uk";
    const hub = uk ? "Под-системи та картриджі" : "Под-системы и картриджи";
    const devices = pod.Types["pod-systemy"];
    assert.equal(pod.title, hub);
    assert.deepEqual(Object.keys(pod.Metadata).sort(), [
      "description",
      "title"
    ]);
    assert.equal(pod.Metadata.title, `${hub} — каталог | Hookah Store`);
    assert.equal(
      devices.title,
      uk ? "Под-системи (подіки)" : "Под-системы (подики)"
    );
    assert.equal(
      devices.Metadata.title,
      uk
        ? "Купити под-систему (подік) — Elf Bar, Vaporesso, Lost Vape"
        : "Купить под-систему (подик) — Elf Bar, Vaporesso, Lost Vape"
    );
    assert.match(pod.Main.intro.join(" "), /\{min\} до \{max\}/);
    for (const type of POD_TYPES) {
      assert.match(pod.Types[type].intro.join(" "), /\{min\}/);
    }
    const intro = pod.Main.intro[0];
    assert.deepEqual(intro.match(/\[[^\]]+\]\([^)]+\)/g), [
      `[${uk ? "купити под-систему" : "купить под-систему"}](/${locale}/pod/pod-systemy)`,
      `[${uk ? "картриджі для под-систем" : "картриджи для под-систем"}](/${locale}/pod/kartrydzhi)`
    ]);
    const {
      title,
      Metadata,
      sections,
      faq,
      intro: lead
    } = pod.Types.kartrydzhi;
    const category = uk
      ? "Картриджі для под-систем"
      : "Картриджи для под-систем";
    const keyword = uk ? category : "Картридж для пода";
    assert.equal(title, category);
    for (const text of [Metadata.title, Metadata.description, lead[0]]) {
      assert.ok(text.startsWith(keyword), text);
      assert.match(text, /под-систем/iu);
    }
    assert.doesNotMatch(
      JSON.stringify([title, Metadata, sections, faq, lead]),
      /vaporesso|вапорессо/iu
    );
    for (const key of ["title", "description"])
      assert.match(pod.Product.Metadata[key], /\{name\}/, key);
    for (const type of POD_TYPES) {
      const { Brands } = pod.Types[type];
      for (const path of [
        "title",
        "Metadata.title",
        "Metadata.description",
        "description"
      ])
        assert.match(get(Brands, path), /\{name\}/, `${type}.Brands.${path}`);
    }
  });

  test(`${locale} pod metadata fits search result limits`, () => {
    // City pages quote recorded delivery facts; city-pages.test.mjs checks them filled in.
    const entries = strings(pod, "Pod").filter(
      ([path]) =>
        /\.Metadata\.\w+$/.test(path) &&
        !CITY_SLUGS.some((city) => path.includes(`.Landings.${city}.`))
    );
    assert.ok(entries.length >= 4 + 2 + 2 * 2 + 2 * 2, `${entries.length}`);
    for (const [path, raw] of entries) {
      const value = fill(raw);
      const limit = /\.title\w*$/.test(path) ? 65 : 160;
      assert.ok(value.length <= limit, `${path}: ${value.length}`);
    }
    const productTitle = pod.Product.Metadata.title.replace(
      "{name}",
      LONGEST_PRODUCT_NAME[locale]
    );
    assert.ok(productTitle.length <= 65, productTitle);
    for (const type of POD_TYPES) {
      const description = fill(pod.Types[type].Brands.description);
      assert.ok(description.length <= 160, `${type} brand description`);
    }
  });

  test(`${locale} pod titles differ from headings and are unique`, () => {
    for (const { key, headings, metadata } of pages(pod)) {
      assert.equal(typeof metadata?.title, "string", `${key}.Metadata.title`);
      for (const heading of headings)
        assert.notEqual(metadata.title, heading, key);
    }
    for (const type of POD_TYPES) {
      const { Brands } = pod.Types[type];
      assert.notEqual(fill(Brands.Metadata.title), fill(Brands.title), type);
    }
    const titles = strings(pod, "Pod")
      .filter(([path]) => /\.Metadata\.title\w*$/.test(path))
      .map(([, value]) => value);
    assert.equal(new Set(titles).size, titles.length, "Metadata titles");
    const descriptions = strings(pod, "Pod")
      .filter(([path]) => /\.Metadata\.description\w*$/.test(path))
      .map(([, value]) => value);
    assert.equal(
      new Set(descriptions).size,
      descriptions.length,
      "Metadata descriptions"
    );
    const all = pages(pod);
    const headings = all.map(({ title }) => title);
    assert.equal(new Set(headings).size, headings.length, "H1");
    const questions = all.flatMap(({ faq }) => faq.map(({ title }) => title));
    assert.equal(new Set(questions).size, questions.length, "FAQ titles");
    const answers = all.flatMap(({ faq }) =>
      faq.map(({ subtitle }) => subtitle)
    );
    assert.equal(new Set(answers).size, answers.length, "FAQ answers");
  });

  test(`${locale} pod texts follow the wording rules`, () => {
    const all = strings(pod, "Pod");
    assert.ok(
      all.some(([path]) => path.startsWith("Pod.Main.")),
      "Pod.Main"
    );
    for (const [path, value] of all) {
      if (locale === "ru") assert.doesNotMatch(value, /[іїєґІЇЄҐ]/, path);
      if (locale === "uk") assert.doesNotMatch(value, /[ыэъёЫЭЪЁ]/, path);
      assert.doesNotMatch(value, FORBIDDEN, path);
    }
  });

  test(`${locale} pod hub and type FAQs carry distinct live internal links`, () => {
    for (const { key, own, faq } of pages(pod)) {
      assert.ok(Array.isArray(faq), `${key} FAQ`);
      const hrefs = faq.flatMap(({ subtitle }) => links(subtitle));
      assert.equal(new Set(hrefs).size, hrefs.length, `${key} repeats a link`);
      for (const href of hrefs) {
        assert.ok(href.startsWith(`/${locale}/`), `${key}: ${href}`);
        assert.notEqual(href, `/${locale}${own}`, `${key} links to itself`);
        assert.ok(isLiveRoute(m, href), `${key}: ${href} is not live`);
      }
    }
  });

  test(`${locale} pod hub and type FAQs each carry one delivery answer worded differently`, () => {
    const answers = pages(pod).map(({ key, faq }) => {
      assert.ok(Array.isArray(faq), `${key} FAQ`);
      const delivery = faq
        .map(({ subtitle }) => subtitle)
        .filter((text) => links(text).includes(`/${locale}/delivery-payment`));
      assert.equal(delivery.length, 1, `${key} delivery answers`);
      return delivery[0];
    });
    const wordings = answers.map((answer) => withoutCities(answer, locale));
    assert.equal(new Set(wordings).size, wordings.length);
  });

  test(`${locale} pod hub and pod systems page state the age limit`, () => {
    for (const { key, texts } of pages(pod).filter(({ key }) =>
      ["Pod", "Pod.Types.pod-systemy"].includes(key)
    )) {
      assert.ok(
        texts.some(([, value]) => AGE_LINE.test(value)),
        `${key} has no 18`
      );
    }
  });

  test(`${locale} pod brand FAQs state the age limit`, () => {
    const faqs = POD_TYPES.flatMap((type) =>
      Object.entries(pod.Types[type].Brands)
        .filter(([, node]) => Array.isArray(node?.faq))
        .map(([slug, node]) => [`Pod.Types.${type}.Brands.${slug}`, node.faq])
    );
    assert.ok(faqs.length >= 3, `${faqs.length} brand FAQs`);
    for (const [key, faq] of faqs)
      assert.ok(
        faq.some(({ subtitle }) => AGE_LINE.test(subtitle)),
        `${key} has no age line`
      );
  });

  test(`${locale} pod hub and type pages use at least two names for a pod`, () => {
    for (const { key, texts } of pages(pod)) {
      const text = texts.map(([, value]) => value).join(" ");
      const used = SYNONYMS.filter((synonym) => synonym.test(text));
      assert.ok(used.length >= 2, `${key} uses ${used.length} names`);
    }
  });

  test(`${locale} pod hub guide text follows the text rules`, () => {
    const sections = pod.Main.sections;
    assert.ok(Array.isArray(sections) && sections.length > 0, "sections");
    for (const { title, paragraphs } of sections) {
      assert.ok(title?.trim(), "section title");
      assert.ok(Array.isArray(paragraphs) && paragraphs.length > 0, title);
      for (const paragraph of paragraphs) assert.ok(paragraph.trim(), title);
    }
    const texts = sections.flatMap(({ title, paragraphs }) => [
      title,
      ...paragraphs
    ]);
    const words = texts
      .join(" ")
      .replace(/\]\([^)]+\)/g, "")
      .split(/\s+/)
      .filter((word) => /[\p{L}\d]/u.test(word)).length;
    assert.ok(words > 0, `${locale} Pod.Main text`);
    adviseUnless(
      words >= 600 && words <= 900,
      "text-length",
      `${locale} Pod.Main`,
      `${words} words (guide: 600–900)`
    );
    for (const text of texts) {
      assert.doesNotMatch(text, FORBIDDEN, text);
      if (locale === "ru") assert.doesNotMatch(text, /[іїєґІЇЄҐ]/, text);
    }
    const hrefs = texts.flatMap(links);
    adviseDetails(
      "link-density",
      `${locale} Pod.Main`,
      linkDensityAdvice(words, hrefs.length)
    );
    for (const href of hrefs) {
      assert.ok(href.startsWith(`/${locale}/`), href);
      assert.notEqual(href, `/${locale}/pod`, "links to itself");
      assert.ok(isLiveRoute(m, href), `${href} is not live`);
    }
    const delivery = texts.filter((text) =>
      links(text).includes(`/${locale}/delivery-payment`)
    );
    assert.equal(delivery.length, 1, "delivery paragraphs");
    const faqDelivery = pod.Main.faq
      .map(({ subtitle }) => subtitle)
      .find((text) => links(text).includes(`/${locale}/delivery-payment`));
    assert.notEqual(
      withoutCities(delivery[0], locale),
      withoutCities(faqDelivery, locale)
    );
    assert.ok(
      texts.some((text) => AGE_LINE.test(text)),
      "age limit"
    );
  });

  test(`${locale} home FAQ names the pod section`, () => {
    assert.ok(
      links(m.Home.Main.faq[0].subtitle).includes(`/${locale}/pod`),
      m.Home.Main.faq[0].subtitle
    );
  });
}

test("pod FAQ link guard accepts only stocked pod brands", () => {
  const m = {
    ...messages.uk,
    Pod: {
      Main: { title: "x" },
      Types: Object.fromEntries(
        POD_TYPES.map((type) => [type, { title: "x", Brands: { title: "x" } }])
      )
    }
  };
  for (const href of [
    "/uk/pod",
    "/uk/pod/pod-systemy",
    "/uk/pod/kartrydzhi",
    "/uk/pod/pod-systemy/elf-bar",
    "/uk/pod/pod-systemy/lost-vape",
    "/uk/pod/pod-systemy/vaporesso",
    "/uk/pod/kartrydzhi/elf-bar"
  ])
    assert.equal(isLiveRoute(m, href), true, href);
  for (const href of [
    "/uk/pod/unknown-type",
    "/uk/pod/toString",
    "/uk/pod/kartrydzhi/lost-vape",
    "/uk/pod/pod-systemy/unknown-brand",
    "/uk/pod/pod-systemy/elf-bar/extra"
  ])
    assert.equal(isLiveRoute(m, href), false, href);
  assert.equal(isLiveRoute({ ...messages.uk, Pod: {} }, "/uk/pod"), false);
});

test("uk and ru pod texts are written separately", () => {
  const ru = new Map(pageTexts(messages.ru.Pod));
  const compared = pageTexts(messages.uk.Pod).filter(([path]) =>
    /(\.Metadata\.\w+|\.title|\.subtitle|\.description|\.paragraphs\.\d+)$/.test(
      path
    )
  );
  assert.ok(compared.length >= 30, `${compared.length} texts compared`);
  for (const [path, uk] of compared) {
    assert.equal(typeof ru.get(path), "string", path);
    assert.notEqual(ru.get(path), uk, path);
  }
});
