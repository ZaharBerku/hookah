import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const {
  PRODUCT_DESCRIPTION_LIMIT,
  PRODUCT_TITLE_LIMIT,
  buildProductDescription,
  buildProductMetaText,
  buildProductTitle,
  cleanProductName,
  fitDetails,
  productTypePhrase,
  repeatsName
} = createLoader({})(resolve(src, "utils/seo/productMeta.ts"));

const messages = Object.fromEntries(
  ["uk", "ru"].map((locale) => [
    locale,
    JSON.parse(
      readFileSync(resolve(src, "../messages", `${locale}.json`), "utf8")
    )
  ])
);
const uk = messages.uk.ProductSeo;
const ru = messages.ru.ProductSeo;

test("a product title adds the singular type only when the name lacks it", () => {
  assert.equal(
    buildProductTitle(uk, "Hookah BMW X5 Yellow", "кальян"),
    "Hookah BMW X5 Yellow — купити кальян | Hookah Store"
  );
  assert.equal(
    buildProductTitle(uk, "Чаша для кальяну Oblako Mono", "чашу для кальяну"),
    "Чаша для кальяну Oblako Mono — купити | Hookah Store"
  );
  assert.equal(
    buildProductTitle(uk, "Регулятор жару (калауд) Lotus Black", "калауд"),
    "Регулятор жару (калауд) Lotus Black — купити | Hookah Store"
  );
  assert.equal(
    buildProductTitle(ru, "Шахта кальяна Aroma Mike", "кальян"),
    "Шахта кальяна Aroma Mike — купить | Hookah Store"
  );
  assert.equal(
    buildProductTitle(ru, "Storm Mini Black", "кальян"),
    "Storm Mini Black — купить кальян | Hookah Store"
  );
});

test("a long name drops the type phrase and is never cut", () => {
  const name = "Amotion Valve GT12 Signature Edition Black Chrome";
  const title = buildProductTitle(uk, name, "кальян");
  assert.equal(title, `${name} — купити | Hookah Store`);
  assert.ok(
    buildProductTitle(uk, "Storm X", "кальян").length <= PRODUCT_TITLE_LIMIT
  );
  const longer = `${name} Limited Series With Extra Long Model Name`;
  assert.equal(
    buildProductTitle(uk, longer, "кальян"),
    `${longer} — купити | Hookah Store`
  );
});

test("names lose stray spacing and trailing punctuation", () => {
  assert.equal(
    cleanProductName("Безтабачная смесь SWIPE  (Яблочный пирог ) 50 гр. "),
    "Безтабачная смесь SWIPE (Яблочный пирог) 50 гр"
  );
});

test("type words match names by stem, short words are ignored", () => {
  assert.equal(repeatsName("Чашка для кальяну 2x2", "чашу для кальяну"), true);
  assert.equal(repeatsName("Hookah BMW X5", "кальян"), false);
  assert.equal(repeatsName("Storm Bolt для бонга", "колбу для кальяну"), false);
});

test("type phrases come from the category or from the type slug", () => {
  assert.equal(productTypePhrase(uk.types, ["hookah", "storm", "1"]), "кальян");
  assert.equal(
    productTypePhrase(uk.types, ["coal", "kokosove"]),
    "вугілля для кальяну"
  );
  assert.equal(
    productTypePhrase(uk.types, ["accessory", "chasha"]),
    "чашу для кальяну"
  );
  assert.equal(productTypePhrase(uk.types, ["bong", "bonhy"]), "бонг");
  assert.equal(
    productTypePhrase(uk.types, ["accessory", "inshi-aksesuary-dlia-kalianu"]),
    undefined
  );
});

const product = (extra = {}) => ({
  name: "Колба для кальяну Craft Black",
  price: 600,
  numberOf: 4,
  descriptionMarkdown:
    "## Колба\n\n**Колба для кальяну Craft Black** — колба з товстого скла, висота 28 см. Шийка під ущільнювач.",
  ...extra
});

test("a description names the price, delivery and the product's own details", () => {
  assert.equal(
    buildProductDescription(uk, product()),
    "Колба для кальяну Craft Black — 600 грн. Доставка Новою поштою по Україні. Колба з товстого скла, висота 28 см. Шийка під ущільнювач."
  );
  assert.equal(
    buildProductDescription(
      ru,
      product({
        name: "Колба для кальяна Craft Black",
        descriptionMarkdown: ""
      })
    ),
    "Колба для кальяна Craft Black — 600 грн. Доставка Новой почтой по Украине. Характеристики и фото — на странице товара."
  );
});

test("the description uses the discounted price and honest stock", () => {
  assert.match(
    buildProductDescription(uk, product({ discount: 10 })),
    /— 540 грн\. /
  );
  assert.match(
    buildProductDescription(uk, product({ numberOf: 0 })),
    /^Колба для кальяну Craft Black: ціна 600 грн, зараз немає в наявності\. /
  );
  assert.match(
    buildProductDescription(uk, product({ price: 0 })),
    /^Колба для кальяну Craft Black\. Доставка Новою поштою по Україні\. /
  );
  for (const discount of [100, 150]) {
    const description = buildProductDescription(uk, product({ discount }));
    assert.doesNotMatch(description, /грн/, description);
    assert.match(description, /^Колба для кальяну Craft Black\. Доставка /);
  }
  assert.match(
    buildProductDescription(uk, product({ price: null, numberOf: 0 })),
    /^Колба для кальяну Craft Black: зараз немає в наявності\. /
  );
});

test("age-restricted groups say 18+ before the details", () => {
  const { description } = buildProductMetaText(
    uk,
    product({ name: "Бонг скляний Leaf 30 см" }),
    ["bong", "bonhy"]
  );
  assert.match(description, /Україні\. 18\+\. /);
  const longName = `Бонг скляний Grace Glass ${"Purple Mushroom Percolator ".repeat(5)}36 см`;
  for (const [texts, path] of [
    [uk, ["bong", "bonhy"]],
    [ru, ["tobacco", "swipe"]]
  ]) {
    const long = buildProductMetaText(texts, product({ name: longName }), path);
    assert.ok(long.description.length <= PRODUCT_DESCRIPTION_LIMIT);
    assert.ok(long.description.endsWith(` ${texts.adult}`), long.description);
    const edge = buildProductMetaText(
      texts,
      product({ name: "Бонг ".repeat(16).trim() }),
      path
    );
    assert.ok(edge.description.length <= PRODUCT_DESCRIPTION_LIMIT);
    assert.ok(edge.description.includes(texts.adult), edge.description);
  }
  const hookah = buildProductMetaText(uk, product(), ["hookah", "storm"]);
  assert.doesNotMatch(hookah.description, /18/);
});

test("descriptions stay within the snippet limit and cut on a word", () => {
  const long = product({
    descriptionMarkdown: `Колба з товстого скла ${"і довгим описом ".repeat(30)}`
  });
  for (const texts of [uk, ru]) {
    const description = buildProductDescription(texts, long, { adult: true });
    assert.ok(description.length <= PRODUCT_DESCRIPTION_LIMIT, description);
    assert.ok(description.length >= 140, description);
    assert.match(description, /\S…$/);
    assert.doesNotMatch(description, /(^|\s)\S{1,2}…$/u);
  }
  const tiny = buildProductDescription(
    uk,
    product({
      name: "Безтютюнова суміш SWIPE APPLE TART (Яблуневий пиріг) 50 гр.",
      descriptionMarkdown:
        "Безтютюнова суміш для кальяну Swipe, смак «APPLE TART». Фасування — 50 г."
    }),
    { adult: true }
  );
  assert.equal(
    tiny,
    "Безтютюнова суміш SWIPE APPLE TART (Яблуневий пиріг) 50 гр — 600 грн. Доставка Новою поштою по Україні. 18+. Безтютюнова суміш для кальяну Swipe, смак…"
  );
  const huge = buildProductDescription(uk, product({ name: "X ".repeat(120) }));
  assert.ok(huge.length <= PRODUCT_DESCRIPTION_LIMIT);
});

test("product SEO texts exist in both locales with the same keys", () => {
  const keys = (node) =>
    Object.entries(node).flatMap(([key, value]) =>
      typeof value === "string"
        ? [key]
        : keys(value).map((child) => `${key}.${child}`)
    );
  assert.deepEqual(keys(ru), keys(uk));
  assert.doesNotMatch(JSON.stringify(ru), /[іїєґІЇЄҐ]/);
  for (const [group, namespace] of [
    ["accessory", "Accessory"],
    ["bong", "Bong"]
  ]) {
    for (const type of Object.keys(uk.types[group]))
      assert.ok(messages.uk[namespace].Types[type], `${group}/${type}`);
  }
  for (const texts of [uk, ru]) {
    assert.match(texts.title, /^\{name\} — \S+ \| Hookah Store$/);
    assert.match(
      texts.titleWithType,
      /^\{name\} — \S+ \{type\} \| Hookah Store$/
    );
  }
});

test("details never repeat the name that leads the description", () => {
  const plain = buildProductDescription(
    uk,
    product({
      descriptionMarkdown:
        "**Колба для кальяну Craft Black** має висоту 28 см і товсте скло."
    })
  );
  assert.equal(
    plain,
    "Колба для кальяну Craft Black — 600 грн. Доставка Новою поштою по Україні. Має висоту 28 см і товсте скло."
  );
  const nextSentence = buildProductDescription(
    uk,
    product({
      descriptionMarkdown:
        "Колба для кальяну Craft Black. Висота 28 см, шийка під ущільнювач."
    })
  );
  assert.match(nextSentence, /Україні\. Висота 28 см, шийка під ущільнювач\.$/);
  const bare = buildProductDescription(
    uk,
    product({ descriptionMarkdown: "Колба для кальяну Craft Black (чорна)." })
  );
  assert.ok(bare.endsWith(uk.details), bare);
  const longerWord = buildProductDescription(
    uk,
    product({
      name: "Колба Craft",
      descriptionMarkdown: "Колба Crafted Glass з товстого скла, висота 28 см."
    })
  );
  assert.match(longerWord, /Україні\. Колба Crafted Glass з товстого скла/);
});

test("details end on a sentence or a whole word, never on a short scrap", () => {
  const dangling = new Set(uk.danglingWords.split(" "));
  const sentence =
    "Колба з товстого боросилікатного скла, висота 28 см. Шийка під ущільнювач і широке дно для стійкості.";
  assert.equal(
    fitDetails(sentence, 70, dangling),
    "Колба з товстого боросилікатного скла, висота 28 см."
  );
  assert.equal(
    fitDetails(
      "Колба з товстого прозорого боросилікатного скла для кальяну з широким дном",
      55,
      dangling
    ),
    "Колба з товстого прозорого боросилікатного скла…"
  );
  assert.equal(
    fitDetails("Висока колба з товстого скла і з широким дном", 40, dangling),
    ""
  );
  assert.equal(fitDetails("Коротко про колбу.", 10, dangling), "");
  assert.equal(
    fitDetails("Коротко про колбу.", 30, dangling),
    "Коротко про колбу."
  );
});

test("details never repeat the name without its leading type words", () => {
  const short = buildProductDescription(
    uk,
    product({
      name: "КАЛЬЯН GRAMM SOLO (Сріблястий)",
      descriptionMarkdown:
        "GRAMM SOLO (Сріблястий) — це компактний кальян зі сталі. Висота 45 см."
    })
  );
  assert.ok(
    short.endsWith("Україні. Це компактний кальян зі сталі. Висота 45 см."),
    short
  );
  const inside = buildProductDescription(
    uk,
    product({
      name: "Кальян Replica Roam White",
      descriptionMarkdown:
        "Портативний кальян Replica Roam White постачається з колбою з акрилу. Висота 30 см, вага 900 г."
    })
  );
  assert.ok(inside.endsWith("Україні. Висота 30 см, вага 900 г."), inside);
});

test("a cut keeps units and model codes and never leaves a bracket open", () => {
  const dangling = new Set(uk.danglingWords.split(" "));
  const bowl =
    "Глиняна чаша для кальяну турецької форми висотою 125 мм і з широким дном";
  assert.equal(
    fitDetails(bowl, 60, dangling),
    "Глиняна чаша для кальяну турецької форми висотою 125 мм…"
  );
  assert.equal(
    fitDetails(bowl, 54, dangling),
    "Глиняна чаша для кальяну турецької форми висотою…"
  );
  assert.equal(
    fitDetails(
      "Безтютюнова суміш для кальяну у великій банці 250 г на основі чаю",
      55,
      dangling
    ),
    "Безтютюнова суміш для кальяну у великій банці 250 г…"
  );
  assert.equal(
    fitDetails(
      "Алюмінієвий регулятор жару для кальяну Kaloud Lotus XL з кришкою",
      58,
      dangling
    ),
    "Алюмінієвий регулятор жару для кальяну Kaloud Lotus XL…"
  );
  assert.equal(
    fitDetails(
      "Алюмінієвий регулятор жару для кальяну нової версії V2 з кришкою",
      57,
      dangling
    ),
    "Алюмінієвий регулятор жару для кальяну нової версії V2…"
  );
  assert.equal(
    fitDetails(
      "Висока колба для кальяну з товстого прозорого скла (боросилікатне скло високої якості) і широким дном",
      70,
      dangling
    ),
    "Висока колба для кальяну з товстого прозорого скла…"
  );
  assert.equal(
    fitDetails(
      "Безтютюнова суміш для кальяну на основі чаю зі смаком «Яблуневий пиріг з корицею» від Swipe",
      70,
      dangling
    ),
    "Безтютюнова суміш для кальяну на основі чаю зі смаком…"
  );
});

test("details stop before a later sentence that starts with the name again", () => {
  const description = buildProductDescription(
    uk,
    product({
      numberOf: 0,
      descriptionMarkdown:
        "Колба для кальяну від Craft. Матеріал — скло. Колба для кальяну Craft Black шукайте в каталозі."
    })
  );
  assert.ok(
    description.endsWith("Колба для кальяну від Craft. Матеріал — скло."),
    description
  );
});
