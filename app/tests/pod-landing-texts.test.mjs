import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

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
const { POD_CITIES, POD_LANDINGS, POD_TYPES } = load(
  resolve(src, "utils/catalog/pod.ts")
);
const { CATALOG_LANDINGS, getCatalogLandingMessages } = load(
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
// Pages that render noindex at launch: 0,6 Ohm until a product exists, cities other than Kyiv until they have city facts.
const INDEXED_CITIES = ["kyiv"];
const LAUNCH_NOINDEX = [
  "pod/kartrydzhi/0-6-om",
  ...POD_CITIES.filter((city) => !INDEXED_CITIES.includes(city)).map(
    (city) => `pod/pod-systemy/${city}`
  )
];
const MIN_SECTION_LINKS = 5;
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
  /купит|купуй|купить|знижк|скидк|акці|акци|хіт|хит|найкращ|лучш|вигідн|выгодн|шкод|вред|здоров|смак|вкус|дешев|бонус|безпечн|безопасн|промо|розпродаж|распродаж|кешбек|кэшбэк|подарун|подарок|новинк|популярн|безкоштовн|бесплатн|рідин|жидкост|нікотин|никотин/i;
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

const landingNode = (m, type, slug) =>
  get(m, `Pod.Types.${type}.Landings.${slug}`);

const cityEntry = (locale, city) =>
  getCatalogLandingMessages(messages[locale], "pod", city);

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
  ...POD_CITIES.flatMap((city) =>
    strings(landingNode(m, "pod-systemy", city), city)
  ),
  ...strings(m.Pod?.CityPage, "Pod.CityPage"),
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
      const key = `Pod.Types.${type}.Landings.${slug}`;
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
      assert.ok(Array.isArray(node.faq), `${key}.faq`);
      assert.ok(
        node.faq.length >= 3 && node.faq.length <= 5,
        `${key} FAQ size ${node.faq.length}`
      );
      for (const item of node.faq) {
        assert.ok(item.title?.trim(), `${key} FAQ title`);
        assert.ok(item.subtitle?.trim(), `${key} FAQ answer`);
      }
    }
  });

  test(`${locale} pod city forms and city page template exist`, () => {
    for (const city of POD_CITIES) {
      const node = landingNode(m, "pod-systemy", city);
      for (const form of CITY_FORM_KEYS) {
        assert.equal(typeof node?.[form], "string", `${city}.${form}`);
        assert.ok(node[form].trim(), `${city}.${form}`);
      }
      for (const form of SHARED_FORM_KEYS)
        assert.equal(
          node[form],
          m.Hookah.Landings[city][form],
          `${city}.${form}`
        );
    }
    const page = m.Pod?.CityPage;
    for (const path of [
      "title",
      "Metadata.title",
      "Metadata.description",
      "delivery.title",
      "delivery.courier",
      "faqTitle",
      "courierFaq.title",
      "courierFaq.subtitle"
    ]) {
      const value = get(page, path);
      assert.equal(typeof value, "string", `Pod.CityPage.${path}`);
      assert.ok(value.trim(), `Pod.CityPage.${path}`);
    }
    assert.ok(Array.isArray(page.delivery.paragraphs), "delivery.paragraphs");
    assert.ok(Array.isArray(page.delivery.items), "delivery.items");
    assert.ok(page.delivery.items.length > 0, "delivery.items");
    assert.ok(
      page.prices !== null &&
        typeof page.prices === "object" &&
        !Array.isArray(page.prices),
      "prices"
    );
    assert.ok(Array.isArray(page.faq) && page.faq.length > 0, "faq");
    for (const item of page.faq) {
      assert.ok(item.title?.trim(), "city FAQ title");
      assert.ok(item.subtitle?.trim(), "city FAQ answer");
    }
    assert.notEqual(page.faqTitle, page.title);
  });

  test(`${locale} pod landings resolve through the landing registry`, () => {
    for (const { section, slug, type } of LANDINGS) {
      const entry = getCatalogLandingMessages(m, section, slug);
      assert.ok(entry, `${section}/${slug}`);
      assert.equal(entry.title, landingNode(m, type, slug).title);
    }
  });

  test(`${locale} pod city pages carry the city name in their title`, () => {
    const kyiv = cityEntry(locale, "kyiv");
    assert.ok(kyiv, "kyiv entry");
    assert.equal(typeof kyiv.title, "string");
    assert.match(kyiv.title, CITY_NAMES[locale].kyiv);
    for (const city of POD_CITIES) {
      const entry = cityEntry(locale, city);
      assert.ok(entry, city);
      assert.doesNotMatch(
        JSON.stringify(entry),
        /\{(?:name|to|of|in|inAfterVowel|intoAfterVowel|slug)\}/,
        `${city} keeps a city placeholder`
      );
      assert.match(entry.title, CITY_NAMES[locale][city], `${city} H1`);
      assert.match(entry.Metadata.title, CITY_NAMES[locale][city], city);
      assert.notEqual(entry.Metadata.title, entry.title, city);
    }
    for (const key of [
      "title",
      "Metadata.title",
      "Metadata.description",
      "faqTitle"
    ]) {
      const values = POD_CITIES.map((city) =>
        get(cityEntry(locale, city), key)
      );
      assert.equal(new Set(values).size, values.length, `city ${key}`);
    }
  });

  test(`${locale} pod landing and city metadata fit search result limits`, () => {
    const pages = [
      ...LANDINGS.map(({ type, slug }) => [
        slug,
        landingNode(m, type, slug)?.Metadata
      ]),
      ...POD_CITIES.map((city) => [city, cityEntry(locale, city)?.Metadata])
    ];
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

  test(`${locale} pod landing texts run 150–300 words`, () => {
    for (const { type, slug } of LANDINGS) {
      const { sections } = landingNode(m, type, slug) ?? {};
      assert.ok(Array.isArray(sections), `${slug} sections`);
      const words = wordCount(
        sections.flatMap(({ title, paragraphs }) => [title, ...paragraphs])
      );
      assert.ok(words >= 150 && words <= 300, `${slug}: ${words} words`);
    }
  });

  test(`${locale} pod landing FAQs carry 2–5 distinct live internal links`, () => {
    for (const { type, slug, path } of LANDINGS) {
      const faq = landingNode(m, type, slug)?.faq;
      assert.ok(Array.isArray(faq), `${slug} FAQ`);
      const hrefs = faq.flatMap(({ subtitle }) => links(subtitle));
      assert.ok(
        hrefs.length >= 2 && hrefs.length <= 5,
        `${slug} FAQ has ${hrefs.length} links`
      );
      assert.equal(new Set(hrefs).size, hrefs.length, `${slug} repeats a link`);
      for (const href of hrefs) assertLiveLink(m, locale, slug, href, path);
    }
  });

  test(`${locale} pod landing section links are live and not dense`, () => {
    for (const { type, slug, path } of LANDINGS) {
      const texts = (landingNode(m, type, slug)?.sections ?? []).flatMap(
        ({ title, paragraphs }) => [title, ...paragraphs]
      );
      const hrefs = texts.flatMap(links);
      assert.ok(
        hrefs.length >= MIN_SECTION_LINKS,
        `${slug}: only ${hrefs.length} links`
      );
      assert.ok(
        hrefs.length <= (wordCount(texts) / 100) * 5,
        `${slug}: ${hrefs.length} links`
      );
      for (const href of hrefs) assertLiveLink(m, locale, slug, href, path);
    }
  });

  test(`${locale} pod city FAQ carries 2–5 distinct live internal links`, () => {
    for (const city of POD_CITIES) {
      const entry = cityEntry(locale, city);
      assert.ok(Array.isArray(entry?.faq), `${city} FAQ`);
      const hrefs = entry.faq.flatMap(({ subtitle }) => links(subtitle));
      assert.ok(
        hrefs.length >= 2 && hrefs.length <= 5,
        `${city} FAQ has ${hrefs.length} links`
      );
      assert.equal(new Set(hrefs).size, hrefs.length, `${city} repeats a link`);
      const own = `pod/pod-systemy/${city}`;
      for (const href of [
        ...hrefs,
        ...strings(entry.delivery).flatMap(([, text]) => links(text))
      ])
        assertLiveLink(m, locale, city, href, own);
    }
  });

  test(`${locale} pod city delivery uses only the store's delivery facts`, () => {
    const page = m.Pod?.CityPage;
    assert.ok(page, "Pod.CityPage");
    const known = new Set([
      ...strings(m.Hookah.CityPage).flatMap(([, text]) => numbers(text)),
      "18"
    ]);
    const texts = strings({
      delivery: page.delivery,
      faq: page.faq,
      courierFaq: page.courierFaq,
      Metadata: page.Metadata
    });
    for (const [path, text] of texts)
      for (const value of numbers(text))
        assert.ok(known.has(value), `Pod.CityPage.${path}: ${value}`);
    assert.ok(
      strings(page.delivery).some(([, text]) =>
        links(text).includes(`/${locale}/delivery-payment`)
      ),
      "delivery links the delivery page"
    );
  });

  test(`${locale} pod city pages and every pod landing state the age limit`, () => {
    const pages = [
      ["Pod.CityPage", strings(m.Pod?.CityPage)],
      ...LANDINGS.map(({ type, slug }) => [
        slug,
        landingTexts(landingNode(m, type, slug))
      ])
    ];
    for (const [key, texts] of pages)
      assert.ok(
        texts.some(([, value]) => /(?<!\d)18(?!\d)/.test(value)),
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

  test(`${locale} every pod city page has its own sections, FAQ and metadata`, () => {
    const own = (city) => landingNode(m, "pod-systemy", city);
    for (const city of POD_CITIES) {
      const node = own(city);
      assert.ok(Array.isArray(node.sections) && node.sections.length, city);
      assert.ok(
        node.faq.length >= 3 && node.faq.length <= 5,
        `${city} FAQ size ${node.faq.length}`
      );
      const texts = strings({
        Metadata: node.Metadata,
        sections: node.sections,
        faq: node.faq
      }).map(([, text]) => text);
      assert.ok(
        texts.some((text) => CITY_NAMES[locale][city].test(text)),
        `${city} never names its city`
      );
    }
    for (const read of [
      (node) => node.Metadata.title,
      (node) => node.Metadata.description,
      (node) => JSON.stringify(node.sections),
      (node) => node.sections[0].title
    ]) {
      const values = POD_CITIES.map((city) => read(own(city)));
      assert.equal(new Set(values).size, values.length);
    }
    const questions = POD_CITIES.flatMap((city) =>
      own(city).faq.map(({ title }) =>
        title.replace(CITY_NAMES[locale][city], "")
      )
    );
    assert.equal(new Set(questions).size, questions.length, "FAQ questions");
  });

  test(`${locale} pod city sections run 80–250 words with live, not dense links`, () => {
    for (const city of POD_CITIES) {
      const texts = landingNode(m, "pod-systemy", city).sections.flatMap(
        ({ title, paragraphs }) => [title, ...paragraphs]
      );
      const words = wordCount(texts);
      assert.ok(words >= 80 && words <= 250, `${city}: ${words} words`);
      const hrefs = texts.flatMap(links);
      assert.ok(hrefs.length >= 3, `${city}: ${hrefs.length} links`);
      assert.ok(hrefs.length <= (words / 100) * 5, `${city}: ${hrefs.length}`);
      assert.equal(new Set(hrefs).size, hrefs.length, `${city} repeats a link`);
      for (const href of hrefs)
        assertLiveLink(m, locale, city, href, `pod/pod-systemy/${city}`);
    }
  });

  test(`${locale} pod city texts use only numbers the store's texts already state`, () => {
    const known = new Set(
      [
        ...strings(m.Hookah.CityPage),
        ...strings(m.Pod.Main),
        ...strings(m.Pod.Types),
        ...strings(m.Pod.CityPage)
      ].flatMap(([, text]) => numbers(text))
    );
    for (const city of POD_CITIES) {
      const { Metadata, sections, faq } = landingNode(m, "pod-systemy", city);
      for (const [path, text] of strings({ Metadata, sections, faq }, city))
        for (const value of numbers(text))
          assert.ok(known.has(value), `${path}: ${value}`);
    }
  });

  test(`${locale} the pod city links block names the other cities and the hookah page of the city`, () => {
    const block = m.Pod.CityPage.links;
    assert.ok(block.title.trim());
    assert.equal(
      block.paragraphs.filter((text) => text.includes("{citiesOf}")).length,
      1
    );
    assert.deepEqual(links(block.sister), [`/${locale}/hookah/{slug}`]);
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

  test(`${locale} pod type page city links hold one city list`, () => {
    const sections = m.CityLandings?.pod?.Links?.sections;
    assert.ok(Array.isArray(sections) && sections.length > 0, "sections");
    const paragraphs = sections.flatMap(({ title, paragraphs }) => {
      assert.ok(title?.trim(), "section title");
      assert.ok(Array.isArray(paragraphs) && paragraphs.length, title);
      return paragraphs;
    });
    assert.equal(
      paragraphs.filter((text) => text.includes("{citiesOf}")).length,
      1
    );
    for (const href of paragraphs.flatMap(links))
      assertLiveLink(m, locale, "CityLandings.pod.Links", href);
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
    [...POD_CITIES]
  );
  const withoutCities = structuredClone(messages.uk);
  delete withoutCities.Pod.CityPage;
  for (const landing of cities) {
    const indexed = INDEXED_CITIES.includes(landing.slug);
    assert.equal(landing.indexable, indexed, landing.slug);
    const href = `/uk/pod/pod-systemy/${landing.slug}`;
    assert.equal(isLiveRoute(messages.uk, href), indexed, landing.slug);
    assert.equal(isLiveRoute(withoutCities, href), false, landing.slug);
  }
  assert.equal(isLiveRoute(messages.uk, "/uk/pod/pod-systemy/lutsk"), false);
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
