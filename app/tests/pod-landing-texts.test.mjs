import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { adviseDetails, adviseUnless } from "./support/advisories.mjs";
import { AGE_LINE } from "./support/age-line.mjs";
import { faqLinksAdvice, linkDensityAdvice } from "./support/link-norm.mjs";
import { isLiveRoute } from "./support/live-routes.mjs";
import { createLoader, src } from "./support/load-tsx.mjs";

const LOCALES = ["uk", "ru"];
const messages = Object.fromEntries(
  LOCALES.map((locale) => [
    locale,
    JSON.parse(
      readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
    )
  ])
);

const load = createLoader({});
const { POD_LANDINGS, POD_TYPES } = load(resolve(src, "utils/catalog/pod.ts"));
const { CATALOG_LANDINGS, CITY_SLUGS, getCatalogLandingMessages } = load(
  resolve(src, "utils/catalog/catalogLandings.ts")
);

const SECTION_OF = { "pod-systemy": "pod", kartrydzhi: "cartridge" };
const LANDINGS = POD_TYPES.flatMap((type) =>
  POD_LANDINGS[type].map(({ slug }) => ({
    type,
    slug,
    section: SECTION_OF[type],
    path: `pod/${type}/${slug}`
  }))
);
// Pages that render noindex at launch: 0,6 Ohm until a product exists.
const LAUNCH_NOINDEX = ["pod/kartrydzhi/0-6-om"];
const CITY_FORM_KEYS = [
  "name",
  "to",
  "of",
  "in",
  "inAfterVowel",
  "intoAfterVowel"
];
// Forms that must read the same as the hookah city pages of the same city.
const SHARED_FORM_KEYS = ["name", "to", "of", "in"];

const FORBIDDEN =
  /купите|купіть|купи(?![а-яёіїєґ])|замовляй|купуй|знижк|скидк|акці|акци|хіт|хит|найкращ|лучш|вигідн|выгодн|шкод|вред|здоров|дешев|бонус|безпечн|безопасн|промо|розпродаж|распродаж|кешбек|кэшбэк|подарун|подарок|популярн|безкоштовн|бесплатн|недорог|закажи|заказывай|замов(?![а-яёіїєґ])|замовте|придбай|покупай/i;
const CITY_NAMES = {
  uk: {
    kyiv: /Київ|Києв/,
    kharkiv: /Харків|Харков/,
    odesa: /Одес/,
    dnipro: /Дніпр/,
    lviv: /Львів|Львов/
  },
  ru: {
    kyiv: /Киев/,
    kharkiv: /Харьков/,
    odesa: /Одесс/,
    dnipro: /Днепр/,
    lviv: /Львов/
  }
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

const wordCount = (texts) =>
  texts
    .join(" ")
    .replace(/\]\([^)]+\)/g, "")
    .split(/\s+/)
    .filter((word) => /[\p{L}\d]/u.test(word)).length;

const numbers = (text) =>
  [...text.replace(/\{\w+\}/g, "").matchAll(/\d+(?:[.,–-]\d+)*/g)].map(
    ([value]) => value
  );

const landingKey = (type, slug) => `Pod.Types.${type}.Landings.${slug}`;
const landingNode = (m, type, slug) => get(m, landingKey(type, slug));

const landingTexts = (node) =>
  strings({
    name: node?.name,
    title: node?.title,
    Metadata: node?.Metadata,
    sections: node?.sections,
    faq: node?.faq
  });

const newTexts = (m) => [
  ...LANDINGS.flatMap(({ type, slug }) =>
    strings(landingNode(m, type, slug), `${type}.${slug}`)
  ),
  ...CITY_SLUGS.flatMap((city) =>
    strings(landingNode(m, "pod-systemy", city), city)
  ),
  ...strings(m.CityLandings?.pod, "CityLandings.pod")
];

const assertLiveLink = (m, locale, key, href, own) => {
  assert.ok(href.startsWith(`/${locale}/`), `${key}: ${href}`);
  assert.ok(
    !LAUNCH_NOINDEX.some((path) => href === `/${locale}/${path}`),
    `${key}: ${href} is noindex at launch`
  );
  if (own) assert.notEqual(href, `/${locale}/${own}`, `${key} links to itself`);
  assert.ok(isLiveRoute(m, href), `${key}: ${href} is not live`);
};

for (const locale of LOCALES) {
  const m = messages[locale];

  test(`${locale} pod landing keys exist`, () => {
    for (const { type, slug } of LANDINGS) {
      const node = landingNode(m, type, slug);
      const key = landingKey(type, slug);
      for (const path of [
        "name",
        "title",
        "Metadata.title",
        "Metadata.description"
      ]) {
        const value = get(node, path);
        assert.equal(typeof value, "string", `${key}.${path}`);
        assert.ok(value.trim(), `${key}.${path}`);
      }
      assert.ok(Array.isArray(node.sections), `${key}.sections`);
      assert.ok(node.sections.length > 0, `${key}.sections`);
      for (const { title, paragraphs } of node.sections) {
        assert.ok(title?.trim(), `${key} section title`);
        assert.ok(Array.isArray(paragraphs) && paragraphs.length, key);
        for (const paragraph of paragraphs) assert.ok(paragraph.trim(), key);
      }
      assert.ok(
        Array.isArray(node.faq) && node.faq.length > 0,
        `${locale} ${key} FAQ`
      );
      adviseUnless(
        node.faq.length >= 3 && node.faq.length <= 5,
        "faq-size",
        `${locale} ${key}`,
        `${node.faq.length} questions (guide: 3–5)`
      );
      for (const item of node.faq) {
        assert.ok(item.title?.trim(), `${key} FAQ title`);
        assert.ok(item.subtitle?.trim(), `${key} FAQ answer`);
      }
    }
  });

  test(`${locale} pod landings resolve through the landing registry`, () => {
    for (const { section, slug, type } of LANDINGS) {
      const entry = getCatalogLandingMessages(m, section, slug);
      assert.ok(entry, `${section}/${slug}`);
      assert.equal(entry.title, landingNode(m, type, slug).title);
    }
  });

  test(`${locale} pod landing metadata fits search result limits`, () => {
    const pages = LANDINGS.map(({ type, slug }) => [
      slug,
      landingNode(m, type, slug)?.Metadata
    ]);
    for (const [key, metadata] of pages) {
      assert.equal(typeof metadata?.title, "string", `${key} title`);
      assert.equal(typeof metadata?.description, "string", `${key} desc`);
      assert.ok(metadata.title.length <= 65, `${key}: ${metadata.title}`);
      assert.ok(
        metadata.description.length <= 160,
        `${key}: ${metadata.description.length}`
      );
    }
  });

  test(`${locale} pod landing titles differ from headings and are unique`, () => {
    const nodes = LANDINGS.map(({ type, slug }) => [
      slug,
      landingNode(m, type, slug)
    ]);
    for (const [slug, node] of nodes) {
      assert.equal(typeof node?.title, "string", slug);
      assert.notEqual(node.Metadata?.title, node.title, slug);
    }
    for (const read of [
      (node) => node.title,
      (node) => node.Metadata.title,
      (node) => node.Metadata.description
    ]) {
      const values = nodes.map(([, node]) => read(node));
      assert.equal(new Set(values).size, values.length);
    }
    const questions = nodes.flatMap(([, node]) =>
      node.faq.map(({ title }) => title)
    );
    assert.equal(new Set(questions).size, questions.length, "FAQ titles");
  });

  test(`${locale} pod landing texts have content and report word counts`, () => {
    for (const { type, slug } of LANDINGS) {
      const { sections } = landingNode(m, type, slug) ?? {};
      assert.ok(Array.isArray(sections), `${slug} sections`);
      const words = wordCount(
        sections.flatMap(({ title, paragraphs }) => [title, ...paragraphs])
      );
      assert.ok(words > 0, `/${locale}/pod/${type}/${slug} text`);
      adviseUnless(
        words >= 150 && words <= 300,
        "text-length",
        `${locale} ${landingKey(type, slug)}`,
        `${words} words (guide: 150–300)`
      );
    }
  });

  test(`${locale} pod landing FAQs carry distinct live internal links`, () => {
    for (const { type, slug, path } of LANDINGS) {
      const faq = landingNode(m, type, slug)?.faq;
      assert.ok(Array.isArray(faq), `${slug} FAQ`);
      const hrefs = faq.flatMap(({ subtitle }) => links(subtitle));
      adviseDetails(
        "faq-links",
        `${locale} ${landingKey(type, slug)}`,
        faqLinksAdvice(hrefs.length)
      );
      assert.equal(new Set(hrefs).size, hrefs.length, `${slug} repeats a link`);
      for (const href of hrefs) assertLiveLink(m, locale, slug, href, path);
    }
  });

  test(`${locale} pod landing section links are live`, () => {
    for (const { type, slug, path } of LANDINGS) {
      const texts = (landingNode(m, type, slug)?.sections ?? []).flatMap(
        ({ title, paragraphs }) => [title, ...paragraphs]
      );
      const hrefs = texts.flatMap(links);
      adviseDetails(
        "link-density",
        `${locale} ${landingKey(type, slug)}`,
        linkDensityAdvice(wordCount(texts), hrefs.length)
      );
      for (const href of hrefs) assertLiveLink(m, locale, slug, href, path);
    }
  });

  test(`${locale} every pod landing states the age limit`, () => {
    const pages = LANDINGS.map(({ type, slug }) => [
      slug,
      landingTexts(landingNode(m, type, slug))
    ]);
    for (const [key, texts] of pages)
      assert.ok(
        texts.some(([, value]) => AGE_LINE.test(value)),
        `${key} has no 18`
      );
  });

  test(`${locale} pod landings use at least two names for a pod`, () => {
    for (const { type, slug } of LANDINGS) {
      const text = landingTexts(landingNode(m, type, slug))
        .map(([, value]) => value)
        .join(" ");
      const used = SYNONYMS.filter((synonym) => synonym.test(text));
      assert.ok(used.length >= 2, `${slug} uses ${used.length} names`);
    }
  });

  test(`${locale} pod landing and city texts follow the wording rules`, () => {
    const all = newTexts(m);
    assert.ok(all.length >= LANDINGS.length * 6, `${all.length} texts`);
    for (const [path, value] of all) {
      if (locale === "ru") assert.doesNotMatch(value, /[іїєґІЇЄҐ]/, path);
      if (locale === "uk") assert.doesNotMatch(value, /[ыэъёЫЭЪЁ]/, path);
      assert.doesNotMatch(value, FORBIDDEN, path);
    }
  });

  test(`${locale} no pod text links a page that is noindex at launch`, () => {
    const texts = [
      ...strings(m.Pod, "Pod"),
      ...strings(m.CityLandings?.pod, "CityLandings.pod")
    ];
    for (const [key, text] of texts)
      for (const href of links(text))
        assert.ok(
          !LAUNCH_NOINDEX.some((path) => href === `/${locale}/${path}`),
          `${key}: ${href}`
        );
  });

  test(`${locale} every indexable pod landing is linked from the hub or type texts`, () => {
    const texts = [
      ...strings(m.Pod?.Main, "Pod.Main"),
      ...POD_TYPES.flatMap((type) => {
        const { Landings, ...own } = m.Pod?.Types?.[type] ?? {};
        return strings(own, `Pod.Types.${type}`);
      })
    ];
    const linked = new Set(texts.flatMap(([, text]) => links(text)));
    for (const { path } of LANDINGS) {
      const href = `/${locale}/${path}`;
      if (LAUNCH_NOINDEX.includes(path)) continue;
      assert.ok(linked.has(href), `${href} has no inbound link`);
    }
  });

  test(`${locale} pod hub and type FAQs link the pod landings`, () => {
    const landingPaths = new Set(
      LANDINGS.map(({ path }) => `/${locale}/${path}`)
    );
    const faqs = [
      ["Pod.Main", m.Pod?.Main?.faq],
      ...POD_TYPES.map((type) => [
        `Pod.Types.${type}`,
        m.Pod?.Types?.[type]?.faq
      ])
    ];
    for (const [key, faq] of faqs) {
      assert.ok(Array.isArray(faq), `${key} FAQ`);
      const hrefs = faq.flatMap(({ subtitle }) => links(subtitle));
      assert.ok(
        hrefs.some((href) => landingPaths.has(href)),
        `${key} links no pod landing`
      );
    }
  });
}

test("pod landing and city routes are live only with their texts", () => {
  const paths = LANDINGS.map(({ path }) => path);
  for (const path of paths)
    assert.equal(isLiveRoute(messages.uk, `/uk/${path}`), true, path);
  const withoutLandings = structuredClone(messages.uk);
  for (const type of POD_TYPES) delete withoutLandings.Pod.Types[type].Landings;
  for (const path of paths)
    assert.equal(isLiveRoute(withoutLandings, `/uk/${path}`), false, path);
  const cities = CATALOG_LANDINGS.filter(
    ({ section, city }) => section === "pod" && city
  );
  assert.deepEqual(
    cities.map(({ slug }) => slug),
    [...CITY_SLUGS]
  );
  const withoutCities = structuredClone(messages.uk);
  for (const city of CITY_SLUGS)
    delete withoutCities.Pod.Types["pod-systemy"].Landings[city];
  for (const landing of cities) {
    const href = `/uk/pod/pod-systemy/${landing.slug}`;
    assert.equal(
      isLiveRoute(messages.uk, href),
      Boolean(getCatalogLandingMessages(messages.uk, "pod", landing.slug)),
      landing.slug
    );
    assert.equal(isLiveRoute(withoutCities, href), false, landing.slug);
  }
  assert.equal(isLiveRoute(messages.uk, "/uk/pod/pod-systemy/lutsk"), true);
  assert.equal(
    isLiveRoute(messages.uk, "/uk/pod/pod-systemy/unknown-city"),
    false
  );
  assert.equal(isLiveRoute(messages.uk, "/uk/pod/kartrydzhi/kyiv"), false);
});

test("uk and ru pod landing and city texts are written separately", () => {
  const ru = new Map(newTexts(messages.ru));
  const compared = newTexts(messages.uk).filter(
    ([path]) =>
      !/\.(?:name|to|of|in|inAfterVowel|intoAfterVowel)$/.test(path) &&
      /(\.Metadata\.\w+|\.title|\.subtitle|\.paragraphs\.\d+|\.items\.\d+|\.courier|faqTitle)$/.test(
        path
      )
  );
  assert.ok(compared.length >= 60, `${compared.length} texts compared`);
  for (const [path, uk] of compared) {
    assert.equal(typeof ru.get(path), "string", path);
    assert.notEqual(ru.get(path), uk, path);
  }
});
