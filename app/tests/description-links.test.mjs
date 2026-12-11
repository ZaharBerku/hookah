import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const isRelatedType = (href) =>
  /^\/(uk|ru)\/(accessory|coal)\/[^/]+$/.test(href);

const { micromark } = await import("micromark");
const load = createLoader({ micromark: { micromark } });
const {
  linkDescriptionHtml,
  getDescriptionLinkTargets,
  DESCRIPTION_LINK_TYPES
} = load(resolve(src, "utils/seo/descriptionLinks.ts"));
const { withDescriptionHtml } = load(resolve(src, "utils/markdown.ts"));

const messages = {
  uk: appRequire("./messages/uk.json"),
  ru: appRequire("./messages/ru.json")
};

const product = ({
  category,
  type,
  brand = "karma",
  brandName = "KARMA",
  subtype
}) => ({
  compositeId: "623-kalyan-karma",
  category: { data: { attributes: { name: category } } },
  type: type ? { data: { attributes: { slugType: type } } } : { data: null },
  brand: { data: { attributes: { slug: brand, name: brandName } } },
  ...(subtype ? { subtype: { data: { attributes: { slug: subtype } } } } : {})
});

const hrefs = (html) =>
  [...html.matchAll(/<a href="([^"]+)">/g)].map((m) => m[1]);
const anchors = (html) =>
  [...html.matchAll(/<a href="([^"]+)">([^<]*)<\/a>/g)].map(
    ([, href, text]) => [href, text]
  );

const karma = [
  "## Кальян KARMA 3.0 — високий кальян",
  "**Кальян KARMA 3.0 Clear Black** — модель українського бренду KARMA заввишки 75 см.",
  "### Характеристики",
  "- **Колір:** чорний",
  "Чорний колір робить кальян темним силуетом. Інший кальян KARMA теж підійде."
].join("\n\n");

test("hookah descriptions link the first plain brand and category mentions", () => {
  const html = micromark(karma);
  const linked = linkDescriptionHtml(
    html,
    getDescriptionLinkTargets("uk", product({ category: "hookah" }))
  );
  assert.deepEqual(anchors(linked), [
    ["/uk/hookah/karma", "KARMA"],
    ["/uk/hookah", "кальян"]
  ]);
  assert.match(linked, /<h2>Кальян KARMA 3\.0 — високий кальян<\/h2>/);
  assert.match(linked, /<strong>Кальян KARMA 3\.0 Clear Black<\/strong>/);
  assert.match(
    linked,
    /бренду <a href="\/uk\/hookah\/karma">KARMA<\/a> заввишки/
  );
  assert.match(linked, /робить <a href="\/uk\/hookah">кальян<\/a> темним/);
  assert.match(linked, /Інший кальян KARMA теж/);
});

test("russian pages link to russian listings and match inflected nouns", () => {
  const html = micromark(
    "**Кальян KARMA** — модель бренда KARMA.\n\nВысота кальяна 75 см."
  );
  assert.deepEqual(
    anchors(
      linkDescriptionHtml(
        html,
        getDescriptionLinkTargets("ru", product({ category: "hookah" }))
      )
    ),
    [
      ["/ru/hookah/karma", "KARMA"],
      ["/ru/hookah", "кальяна"]
    ]
  );
});

test("matching ignores case but keeps the original text and word boundaries", () => {
  const targets = getDescriptionLinkTargets(
    "uk",
    product({ category: "hookah" })
  );
  const linked = linkDescriptionHtml(
    "<p>Кальянна культура, KARMAS і бренд Karma. Кальяни різні.</p>",
    targets
  );
  assert.deepEqual(anchors(linked), [
    ["/uk/hookah/karma", "Karma"],
    ["/uk/hookah", "Кальяни"]
  ]);
});

test("accessory pages link brand, type and category, at most three links", () => {
  const html = micromark(
    [
      "**Чаша Gusto Bowls Killer** — глиняна чаша від Gusto Bowls.",
      "Така чаша тримає жар. Чашу варто мити. Ще одна чаша Gusto Bowls.",
      "Інші аксесуари є в каталозі."
    ].join("\n\n")
  );
  const linked = linkDescriptionHtml(
    html,
    getDescriptionLinkTargets(
      "uk",
      product({
        category: "accessory",
        type: "chasha",
        brand: "gusto-bowls",
        brandName: "Gusto Bowls"
      })
    )
  );
  assert.deepEqual(anchors(linked), [
    ["/uk/accessory/chasha", "чаша"],
    ["/uk/accessory/chasha/gusto-bowls", "Gusto Bowls"],
    ["/uk/accessory", "аксесуари"]
  ]);
});

test("bowls with a material link the brand on its material page", () => {
  const html = micromark("Глиняна чаша від Gusto Bowls.");
  const linksFor = (fields) =>
    anchors(
      linkDescriptionHtml(
        html,
        getDescriptionLinkTargets(
          "uk",
          product({ brand: "gusto-bowls", brandName: "Gusto Bowls", ...fields })
        )
      )
    ).find(([, text]) => text === "Gusto Bowls")?.[0];
  assert.equal(
    linksFor({ category: "accessory", type: "chasha", subtype: "hlyniani" }),
    "/uk/accessory/chasha/hlyniani/gusto-bowls"
  );
  assert.equal(
    linksFor({ category: "accessory", type: "chasha", subtype: "nope" }),
    "/uk/accessory/chasha/gusto-bowls"
  );
  assert.equal(
    linksFor({ category: "accessory", type: "kolbi", subtype: "hlyniani" }),
    "/uk/accessory/kolbi/gusto-bowls"
  );
});

test("coal pages prefer the type phrase and link the category separately", () => {
  const html = micromark(
    "**Вугілля Unity 72**\n\nКокосове вугілля Unity горить рівно. Вугілля в коробці 1 кг."
  );
  const linked = linkDescriptionHtml(
    html,
    getDescriptionLinkTargets(
      "uk",
      product({
        category: "coal",
        type: "kokosove",
        brand: "unity",
        brandName: "Unity"
      })
    )
  );
  assert.deepEqual(anchors(linked), [
    ["/uk/coal/kokosove", "Кокосове вугілля"],
    ["/uk/coal/kokosove/unity", "Unity"],
    ["/uk/coal", "Вугілля"]
  ]);
  const ru = linkDescriptionHtml(
    micromark("Пачка кокосового угля Unity."),
    getDescriptionLinkTargets(
      "ru",
      product({
        category: "coal",
        type: "kokosove",
        brand: "unity",
        brandName: "Unity"
      })
    )
  );
  assert.deepEqual(hrefs(ru), ["/ru/coal/kokosove", "/ru/coal/kokosove/unity"]);
});

test("existing links, code and every heading level stay untouched", () => {
  const html = micromark(
    [
      "# KARMA кальян",
      "#### KARMA кальян",
      "Див. [кальян KARMA](/uk/hookah/karma) і `KARMA кальян`.",
      "Кальян KARMA."
    ].join("\n\n")
  );
  const linked = linkDescriptionHtml(
    html,
    getDescriptionLinkTargets("uk", product({ category: "hookah" }))
  );
  assert.deepEqual(anchors(linked), [
    ["/uk/hookah/karma", "кальян KARMA"],
    ["/uk/hookah", "Кальян"]
  ]);
  assert.match(linked, /<code>KARMA кальян<\/code>/);
  assert.match(linked, /<h1>KARMA кальян<\/h1>/);
  assert.match(linked, /<h4>KARMA кальян<\/h4>/);
});

test("escaped text and brand names with markup characters are handled", () => {
  const targets = getDescriptionLinkTargets(
    "uk",
    product({ category: "hookah", brand: "b-and-b", brandName: "B&B <Pro>" })
  );
  const linked = linkDescriptionHtml(
    micromark("Бренд B&B <Pro> і 2 < 3 > 1 & кальян."),
    targets
  );
  assert.deepEqual(hrefs(linked), ["/uk/hookah/b-and-b", "/uk/hookah"]);
  assert.match(
    linked,
    /<a href="\/uk\/hookah\/b-and-b">B&amp;B &lt;Pro&gt;<\/a>/
  );
  assert.match(linked, /2 &lt; 3 &gt; 1 &amp; <a/);
});

test("a brand name split across lines still matches", () => {
  const linked = linkDescriptionHtml(
    micromark("Чаша від Gusto\nBowls."),
    getDescriptionLinkTargets(
      "uk",
      product({
        category: "accessory",
        type: "chasha",
        brand: "gusto-bowls",
        brandName: "Gusto Bowls"
      })
    )
  );
  assert.match(
    linked,
    /<a href="\/uk\/accessory\/chasha\/gusto-bowls">Gusto\nBowls<\/a>/
  );
});

test("no links without targets, text, or for removed and unknown listings", () => {
  assert.equal(linkDescriptionHtml("", []), "");
  assert.equal(
    linkDescriptionHtml("<p>Кальян KARMA</p>", []),
    "<p>Кальян KARMA</p>"
  );
  assert.deepEqual(getDescriptionLinkTargets("uk", undefined), []);
  assert.deepEqual(
    getDescriptionLinkTargets("uk", {
      ...product({ category: "hookah" }),
      compositeId: ""
    }),
    []
  );
  assert.deepEqual(
    getDescriptionLinkTargets(
      "uk",
      product({ category: "tobacco", brand: "molfar", brandName: "Molfar" })
    )
      .map(({ href }) => href)
      .filter((href) => !isRelatedType(href)),
    ["/uk/tobacco"]
  );
  assert.deepEqual(
    getDescriptionLinkTargets(
      "uk",
      product({ category: "accessory", type: "unknown-type", brandName: "X" })
    )
      .map(({ href }) => href)
      .filter((href) => !isRelatedType(href)),
    ["/uk/accessory"]
  );
  const other = getDescriptionLinkTargets(
    "uk",
    product({
      category: "accessory",
      type: "inshi-aksesuary-dlia-kalianu",
      brand: "x",
      brandName: "X"
    })
  );
  assert.deepEqual(
    other.map(({ href }) => href).filter((href) => !isRelatedType(href)),
    ["/uk/accessory/inshi-aksesuary-dlia-kalianu/x", "/uk/accessory"]
  );
});

test("swipe mixes link the brand and the mixes listing", () => {
  const linked = linkDescriptionHtml(
    micromark("**Swipe Mango**\n\nБезтютюнова суміш Swipe для кальяну."),
    getDescriptionLinkTargets(
      "uk",
      product({ category: "tobacco", brand: "swipe", brandName: "Swipe" })
    )
  );
  assert.deepEqual(anchors(linked), [
    ["/uk/tobacco", "суміш"],
    ["/uk/tobacco/swipe", "Swipe"]
  ]);
});

test("a target the description already links to is not linked again", () => {
  const linked = linkDescriptionHtml(
    micromark("[Усі кальяни](/uk/hookah). Кальян KARMA."),
    getDescriptionLinkTargets("uk", product({ category: "hookah" }))
  );
  assert.deepEqual(hrefs(linked), ["/uk/hookah", "/uk/hookah/karma"]);
});

test("every listing type has link terms and exists in both locales", () => {
  for (const category of ["coal", "accessory"]) {
    const section = category === "coal" ? "Coal" : "Accessory";
    for (const locale of ["uk", "ru"]) {
      const types = Object.entries(messages[locale][section].Types)
        .filter(([, value]) => typeof value?.title === "string")
        .map(([key]) => key)
        .sort();
      assert.deepEqual(
        Object.keys(DESCRIPTION_LINK_TYPES[category]).sort(),
        types,
        `${category} ${locale}`
      );
      for (const [type, terms] of Object.entries(
        DESCRIPTION_LINK_TYPES[category]
      )) {
        if (type === "inshi-aksesuary-dlia-kalianu") continue;
        assert.ok(terms[locale].length > 0, `${type} ${locale}`);
      }
    }
  }
});

const BONG_TYPES_WITHOUT_NOUN = new Set([
  "trubky",
  "shlify",
  "sitky",
  "papir-ta-konusy"
]);

test("every bong type with a title has link terms unless it is an exception", () => {
  for (const locale of ["uk", "ru"]) {
    const types = Object.entries(messages[locale].Bong.Types)
      .filter(([, value]) => typeof value?.title === "string")
      .map(([key]) => key);
    assert.deepEqual(
      types.filter((type) => !BONG_TYPES_WITHOUT_NOUN.has(type)).sort(),
      Object.keys(DESCRIPTION_LINK_TYPES.bong).sort(),
      locale
    );
    for (const type of BONG_TYPES_WITHOUT_NOUN)
      assert.ok(types.includes(type), `${type} ${locale}`);
    for (const [type, terms] of Object.entries(DESCRIPTION_LINK_TYPES.bong))
      assert.ok(terms[locale].length > 0, `${type} ${locale}`);
  }
});

test("type nouns match the listing titles in both locales", () => {
  for (const [category, section] of [
    ["coal", "Coal"],
    ["accessory", "Accessory"],
    ["bong", "Bong"]
  ]) {
    for (const locale of ["uk", "ru"]) {
      for (const [type, value] of Object.entries(
        messages[locale][section].Types
      )) {
        if (
          typeof value?.title !== "string" ||
          type === "inshi-aksesuary-dlia-kalianu" ||
          (category === "bong" && BONG_TYPES_WITHOUT_NOUN.has(type))
        )
          continue;
        const linked = linkDescriptionHtml(
          `<p>${value.title}</p>`,
          getDescriptionLinkTargets(
            locale,
            product({ category, type, brand: "zz", brandName: "ZZ" })
          )
        );
        assert.ok(
          hrefs(linked).includes(`/${locale}/${category}/${type}`),
          `${locale} ${type}: ${linked}`
        );
      }
    }
  }
});

test("product descriptions get links for the page locale", () => {
  const entry = {
    id: "1",
    attributes: {
      ...product({ category: "hookah" }),
      descriptionMarkdown: "Кальян KARMA."
    }
  };
  assert.equal(
    withDescriptionHtml(entry, "ru").attributes.descriptionHtml,
    '<p><a href="/ru/hookah">Кальян</a> <a href="/ru/hookah/karma">KARMA</a>.</p>'
  );
  const empty = {
    id: "2",
    attributes: { ...entry.attributes, descriptionMarkdown: null }
  };
  assert.equal(withDescriptionHtml(empty, "uk").attributes.descriptionHtml, "");
});

test("plain-text descriptions get escaped paragraphs and the same links", () => {
  const entry = {
    id: "3",
    attributes: {
      ...product({ category: "hookah" }),
      descriptionMarkdown: null,
      descriptions:
        'Кальян KARMA 3.0 <b>Black</b>\r\nДерев\'яне & "щільне" оздоблення.\r\n\r\n\r\nІнший кальян KARMA.\n'
    }
  };
  const { attributes } = withDescriptionHtml(entry, "uk");
  assert.equal(
    attributes.descriptionHtml,
    '<p><a href="/uk/hookah">Кальян</a> <a href="/uk/hookah/karma">KARMA</a> 3.0 &lt;b&gt;Black&lt;/b&gt;<br />\n' +
      "Дерев'яне &amp; &quot;щільне&quot; оздоблення.</p>\n<p>Інший кальян KARMA.</p>"
  );
  assert.equal(attributes.descriptions, null);
});

test("markdown descriptions win over the plain-text field", () => {
  const entry = {
    id: "4",
    attributes: {
      ...product({ category: "hookah" }),
      descriptionMarkdown: "Опис.",
      descriptions: "Старий опис."
    }
  };
  const { attributes } = withDescriptionHtml(entry, "uk");
  assert.equal(attributes.descriptionHtml, "<p>Опис.</p>");
  assert.equal(attributes.descriptions, "Старий опис.");
});

test("a blank plain-text description renders nothing", () => {
  const entry = {
    id: "5",
    attributes: { ...product({ category: "hookah" }), descriptions: " \n\n " }
  };
  assert.equal(withDescriptionHtml(entry, "uk").attributes.descriptionHtml, "");
});

test("entity names, hyphenated words and cart phrases are not linked", () => {
  const amp = getDescriptionLinkTargets(
    "uk",
    product({ category: "hookah", brand: "amp", brandName: "Amp" })
  );
  const entity = linkDescriptionHtml(
    "<p>Fish &amp; chips, Amp inside.</p>",
    amp
  );
  assert.match(entity, /Fish &amp; chips/);
  assert.deepEqual(anchors(entity), [["/uk/hookah/amp", "Amp"]]);

  const hookah = getDescriptionLinkTargets(
    "uk",
    product({ category: "hookah" })
  );
  const hyphen = linkDescriptionHtml(
    "<p>Міні-кальян для дому. Такий кальян легкий.</p>",
    hookah
  );
  assert.match(hyphen, /Міні-кальян для/);
  assert.deepEqual(anchors(hyphen), [["/uk/hookah", "кальян"]]);

  const basket = getDescriptionLinkTargets(
    "uk",
    product({
      category: "accessory",
      type: "koshyky-dlia-vuhillia",
      brand: "hornet",
      brandName: "Hornet"
    })
  );
  const cart = linkDescriptionHtml(
    "<p>Додайте в кошик. Кошик тримає вугілля.</p>",
    basket
  );
  assert.ok(hrefs(cart).includes("/uk/accessory/koshyky-dlia-vuhillia"));
  assert.match(cart, /Додайте в кошик\./);
});

test("brands named with a trailing Hookah also match the short name", () => {
  const targets = getDescriptionLinkTargets(
    "uk",
    product({ category: "hookah", brand: "storm", brandName: "Storm Hookah" })
  );
  const html = linkDescriptionHtml("<p>Комплект Storm Mini DARK.</p>", targets);
  assert.deepEqual(anchors(html), [["/uk/hookah/storm", "Storm"]]);
});

test("existing links in other href forms prevent a duplicate", () => {
  const targets = getDescriptionLinkTargets(
    "uk",
    product({ category: "hookah" })
  );
  for (const href of [
    "/hookah",
    "/uk/hookah/",
    "https://hookahstore.com.ua/uk/hookah"
  ]) {
    const html = linkDescriptionHtml(
      `<p>Дивіться <a href="${href}">каталог</a>. Цей кальян KARMA.</p>`,
      targets
    );
    assert.deepEqual(hrefs(html), [href, "/uk/hookah/karma"], href);
  }
});

test("other product types mentioned in a description link to their listings, up to four links", () => {
  const html = micromark(
    [
      "**Шланг Hornet Soft Touch** — силіконовий шланг Hornet.",
      "### Комплектація",
      "- Шланг",
      "- Мундштук",
      "Підійде до будь-якої колби та чаші. Інші аксесуари в каталозі."
    ].join("\n\n")
  );
  const linked = linkDescriptionHtml(
    html,
    getDescriptionLinkTargets(
      "uk",
      product({
        category: "accessory",
        type: "shlangi",
        brand: "hornet",
        brandName: "Hornet"
      })
    )
  );
  assert.deepEqual(anchors(linked), [
    ["/uk/accessory/shlangi", "шланг"],
    ["/uk/accessory/shlangi/hornet", "Hornet"],
    ["/uk/accessory/kolbi", "колби"],
    ["/uk/accessory", "аксесуари"]
  ]);
  const kit = linkDescriptionHtml(
    micromark("**Шланг set-classic**\n\n- Шланг\n- Мундштук"),
    getDescriptionLinkTargets(
      "uk",
      product({
        category: "accessory",
        type: "shlangi",
        brand: "set",
        brandName: "Set"
      })
    )
  );
  assert.deepEqual(anchors(kit), [
    ["/uk/accessory/shlangi", "Шланг"],
    ["/uk/accessory/mundshtuki", "Мундштук"]
  ]);
});

test("a personal mouthpiece page does not send its own word to the hose mouthpiece listing", () => {
  const targets = getDescriptionLinkTargets(
    "uk",
    product({
      category: "accessory",
      type: "personalni-mundshtuki",
      brand: "yahya",
      brandName: "Yahya"
    })
  );
  assert.ok(!targets.some(({ href }) => href === "/uk/accessory/mundshtuki"));
  const hose = getDescriptionLinkTargets(
    "uk",
    product({
      category: "accessory",
      type: "shlangi",
      brand: "hornet",
      brandName: "Hornet"
    })
  );
  assert.equal(
    hose.filter(({ pattern }) => pattern.includes("мундштук")).length,
    1
  );
});

test("pod type nouns link to their pod type pages in both locales", () => {
  const samples = {
    uk: {
      "pod-systemy": "Нові под-системи для щоденного використання.",
      kartrydzhi: "Змінні картриджі з опором 0.8 Ом."
    },
    ru: {
      "pod-systemy": "Новые под-системы для ежедневного использования.",
      kartrydzhi: "Сменные картриджи с сопротивлением 0.8 Ом."
    }
  };
  for (const locale of ["uk", "ru"]) {
    for (const [type, text] of Object.entries(samples[locale])) {
      const linked = linkDescriptionHtml(
        `<p>${text}</p>`,
        getDescriptionLinkTargets(
          locale,
          product({
            category: "pod",
            type,
            brand: "elf-bar",
            brandName: "Elf Bar"
          })
        )
      );
      assert.ok(
        hrefs(linked).includes(`/${locale}/pod/${type}`),
        `${locale} ${type}: ${linked}`
      );
      assert.ok(
        hrefs(linked).every((href) => href.includes("/pod")),
        linked
      );
    }
  }
});

test("pod descriptions link to the sibling pod type only", () => {
  const cases = [
    ["uk", "pod-systemy", "Підходить з картриджами Elf Bar.", "kartrydzhi"],
    ["uk", "kartrydzhi", "Для под-системи Elf Bar.", "pod-systemy"],
    ["ru", "pod-systemy", "Подходит с картриджами Elf Bar.", "kartrydzhi"],
    ["ru", "kartrydzhi", "Для под-системы Elf Bar.", "pod-systemy"]
  ];
  for (const [locale, type, text, sibling] of cases) {
    const targets = getDescriptionLinkTargets(
      locale,
      product({
        category: "pod",
        type,
        brand: "elf-bar",
        brandName: "Elf Bar"
      })
    );
    const linked = linkDescriptionHtml(`<p>${text}</p>`, targets);
    assert.ok(
      hrefs(linked).includes(`/${locale}/pod/${sibling}`),
      `${locale} ${type}: ${linked}`
    );
    assert.ok(
      hrefs(linked).every((href) => href.startsWith(`/${locale}/pod`)),
      linked
    );
    const hrefList = targets.map(({ href }) => href);
    assert.equal(new Set(hrefList).size, hrefList.length);
    const patterns = targets.map(({ pattern }) => pattern);
    assert.equal(new Set(patterns).size, patterns.length);
  }
});

test("pod products pull no accessory or coal targets", () => {
  const targets = getDescriptionLinkTargets(
    "uk",
    product({ category: "pod", type: "pod-systemy", brand: "elf-bar" })
  );
  assert.ok(targets.every(({ href }) => !isRelatedType(href)));
});
