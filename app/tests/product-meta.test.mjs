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
    "Безтютюнова суміш SWIPE APPLE TART (Яблуневий пиріг) 50 гр — 600 грн. Доставка Новою поштою по Україні. 18+. Характеристики й фото — на сторінці товару."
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
  assert.ok(plain.endsWith(` ${uk.details}`), plain);
  const subject = buildProductDescription(
    uk,
    product({
      descriptionMarkdown:
        "**Колба для кальяну Craft Black** має висоту 28 см. Шийка під ущільнювач і товсте скло."
    })
  );
  assert.equal(
    subject,
    "Колба для кальяну Craft Black — 600 грн. Доставка Новою поштою по Україні. Шийка під ущільнювач і товсте скло."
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
      descriptionMarkdown:
        "Колба для кальяну від Craft з товстого скла. Висота 28 см. Колба для кальяну Craft Black шукайте в каталозі."
    })
  );
  assert.ok(
    description.endsWith(
      "Колба для кальяну від Craft з товстого скла. Висота 28 см."
    ),
    description
  );
});

const brand = (name) => ({ data: { attributes: { name } } });

test("a flavour quoted in the first sentence counts as the name", () => {
  const description = buildProductDescription(
    uk,
    {
      name: "Безнікотинова суміш Swipe Pumpkin Pie (Гарбуз Пиріг) 100 гр",
      brand: brand("Swipe"),
      price: 190,
      numberOf: 5,
      descriptionMarkdown:
        "Смак «Pumpkin Pie (Гарбуз Пиріг)» — позиція Swipe, безнікотинова суміш для кальяну. Вага упаковки — 100 г, вироблено в Україні. Продаж лише особам від 18 років."
    },
    { adult: true }
  );
  assert.equal(
    description,
    "Безнікотинова суміш Swipe Pumpkin Pie (Гарбуз Пиріг) 100 гр — 190 грн. Доставка Новою поштою по Україні. 18+. Вага упаковки — 100 г, вироблено в Україні."
  );
});

test("a number and its unit match with or without a space", () => {
  const coal = buildProductDescription(uk, {
    name: "Вугілля кокосове для кальяну Coco Yahya Asseel без уп., 1кг",
    brand: brand("YAHYA"),
    price: 169,
    numberOf: 5,
    descriptionMarkdown:
      "## Вугілля\n\n**Вугілля кокосове для кальяну Coco Yahya Asseel без уп., 1 кг** — кокосове вугілля YAHYA, виготовлене з кокосової шкаралупи в Індонезії. В одному кілограмі 72 кубики розміром 25х25 мм."
  });
  assert.doesNotMatch(coal.split("Україні. ")[1], /Coco Yahya Asseel/, coal);
  const king = buildProductDescription(uk, {
    name: "Вугілля Coco Yahya Elegance King 1кг",
    brand: brand("YAHYA"),
    price: 300,
    numberOf: 5,
    descriptionMarkdown:
      "Вугілля Coco Yahya Elegance King 1 кг пресоване з кокосової шкаралупи. Кубики 25 мм горять до години."
  });
  assert.ok(king.endsWith("Україні. Кубики 25 мм горять до години."), king);
});

test("details that only echo the name give way to the generic text", () => {
  for (const [texts, name, markdown] of [
    [
      uk,
      "Мундштук для кальяну Yahya Cobra Чорно-золотий",
      "Мундштук для кальяну від Yahya."
    ],
    [
      ru,
      "Мундштук для кальяна Yahya Cobra Черно-золотой",
      "Мундштук для кальяна от Yahya Cobra."
    ]
  ]) {
    const description = buildProductDescription(texts, {
      name,
      brand: brand("YAHYA"),
      price: 450,
      numberOf: 2,
      descriptionMarkdown: markdown
    });
    assert.ok(description.endsWith(` ${texts.details}`), description);
  }
});

test("a name that is the subject of its sentence takes the sentence along", () => {
  const description = buildProductDescription(uk, {
    name: "Кальян YAHYA Octopus (Чорний)",
    brand: brand("YAHYA"),
    price: 5400,
    numberOf: 1,
    descriptionMarkdown:
      "Кальян YAHYA Octopus (Чорний) заввишки 57 см з колбою на 1 л. Шахта зі сталі, мундштук з алюмінію."
  });
  assert.ok(
    description.endsWith("Україні. Шахта зі сталі, мундштук з алюмінію."),
    description
  );
  assert.doesNotMatch(description, /Заввишки/);
});

test("a cut never ends on a single word after a dash", () => {
  const dangling = new Set(uk.danglingWords.split(" "));
  const flavour =
    "Смак яблуневого пирога з корицею й ваніллю — позиція Swipe, безнікотинова суміш";
  const room = flavour.indexOf(" Swipe") + 3;
  assert.equal(
    fitDetails(flavour, room, dangling),
    "Смак яблуневого пирога з корицею й ваніллю…"
  );
  assert.equal(
    fitDetails(flavour, flavour.indexOf(",") + 2, dangling),
    "Смак яблуневого пирога з корицею й ваніллю — позиція Swipe…"
  );
});

test("a name that starts with its own Cyrillic noun gets no type phrase", () => {
  for (const [texts, name] of [
    [uk, "Екран для вугілля Classic Hornet"],
    [ru, "Экран для угля Classic Hornet"]
  ]) {
    const { title } = buildProductMetaText(texts, product({ name }), [
      "accessory",
      "kalaudi"
    ]);
    assert.equal(
      title,
      `${name} — ${texts.title.split(" — ")[1].replace("{name}", name)}`
    );
  }
  assert.equal(
    buildProductTitle(ru, "Storm Mini Black", "кальян"),
    "Storm Mini Black — купить кальян | Hookah Store"
  );
});

test("an out-of-stock description names the delivery when it has no details of its own", () => {
  for (const [texts, delivery] of [
    [uk, "Доставка Новою поштою по Україні після надходження."],
    [ru, "Доставка Новой почтой по Украине после поступления."]
  ]) {
    assert.equal(texts.restockDelivery, delivery);
    for (const extra of [{}, { price: null }]) {
      const bare = buildProductDescription(
        texts,
        product({ numberOf: 0, descriptionMarkdown: "", ...extra })
      );
      assert.ok(bare.includes(`. ${delivery}`), bare);
      assert.ok(bare.length <= PRODUCT_DESCRIPTION_LIMIT, bare);
    }
    const detailed = buildProductDescription(texts, product({ numberOf: 0 }));
    assert.ok(!detailed.includes(delivery), detailed);
    assert.ok(detailed.endsWith("Шийка під ущільнювач."), detailed);
    assert.ok(
      !buildProductDescription(
        texts,
        product({ descriptionMarkdown: "" })
      ).includes(delivery)
    );
  }
});

test("the first words of the name are cut off before a separator", () => {
  const description = buildProductDescription(uk, {
    name: "Шахта кальяну Gipsy Червоний",
    brand: { data: { attributes: { name: "Gipsy" } } },
    price: 1800,
    numberOf: 3,
    descriptionMarkdown:
      "Шахта кальяну Gipsy — сталева шахта заввишки 52 см з червоними вставками."
  });
  assert.ok(
    description.endsWith(
      "Україні. Сталева шахта заввишки 52 см з червоними вставками."
    ),
    description
  );
});

const liveCase = ({
  texts,
  group,
  name,
  brandName,
  price,
  numberOf,
  paragraphs,
  passedOver,
  expected
}) => ({
  texts,
  adult: group === "tobacco" || group === "bong",
  passedOver,
  expected,
  product: {
    name,
    brand: brand(brandName),
    price,
    numberOf,
    descriptionMarkdown: paragraphs.join("\n\n")
  }
});

const liveCases = [
  liveCase({
    texts: ru,
    group: "hookah",
    name: "Кальян Yahya Stick",
    brandName: "YAHYA",
    price: 1269,
    numberOf: 7,
    paragraphs: [
      "Высота кальяна Yahya Stick составляет 43 см. Это на 7 см меньше, чем у синего Yahya Minimal. У обеих моделей шахта крепится к колбе через уплотнитель.",
      "Диаметр внутренней трубки у Stick составляет 13 мм, у Minimal он на миллиметр больше.",
      "На фото видны гладкая серебристая шахта, прозрачная колба с рельефом в виде ромбов и серый шланг. В Stick анодированный алюминий сочетается с нержавеющей сталью.",
      "В базовой версии можно купить кальян Yahya Stick со щипцами и диффузором. Чаша, мундштук и шланг Soft Touch тоже входят в набор."
    ],
    passedOver: "Это на 7 см меньше",
    expected:
      "Кальян Yahya Stick — 1269 грн. Доставка Новой почтой по Украине. Диаметр внутренней трубки у Stick составляет 13 мм, у Minimal он на миллиметр больше."
  }),
  liveCase({
    texts: ru,
    group: "hookah",
    name: "Кальян Yahya Elegance SS 01 Black",
    brandName: "YAHYA",
    price: 4569,
    numberOf: 3,
    paragraphs: [
      "Высота кальяна Yahya Elegance SS 01 Black составляет 70 см. Он на 27 см выше модели Stick. У Elegance шахта крепится к колбе на клик. Для сравнения, у Yahya Stick соединение на уплотнителе.",
      "На фото у кальяна чёрный шланг и серебристая шахта. На стекле колбы видны тёмные дымчатые полосы и радужные блики. Диаметр внутренней трубки составляет 18 мм. В этой модели Yahya использует нержавеющую сталь. Можно купить кальян Elegance SS 01 Black с чашей и диффузором в комплекте."
    ],
    passedOver: "Он на 27 см выше",
    expected:
      "Кальян Yahya Elegance SS 01 Black — 4569 грн. Доставка Новой почтой по Украине. У Elegance шахта крепится к колбе на клик. Для сравнения, у Yahya Stick…"
  }),
  liveCase({
    texts: ru,
    group: "hookah",
    name: "Кальян Totem Monolit Ultra Premium Set",
    brandName: "Totem",
    price: 8145,
    numberOf: 10,
    paragraphs: [
      "В набор Totem Monolit Ultra Premium Set входят чаша, калауд и щипцы. Это кальян высотой 60 см с серебристой шахтой и прозрачной колбой.",
      "Шахта из нержавеющей стали расширяется у горлышка колбы. На стыке стоит уплотнитель. Диаметр внутренней трубки составляет 14 мм.",
      "Диффузор, шланг Soft Touch и мундштук есть и в Premium Set, и в наборе с отдельной шахтой Monolit Ultra. Premium Set подойдёт тем, кто хочет купить кальян сразу с колбой."
    ],
    passedOver: "Это кальян высотой",
    expected:
      "Кальян Totem Monolit Ultra Premium Set — 8145 грн. Доставка Новой почтой по Украине. Шахта из нержавеющей стали расширяется у горлышка колбы."
  }),
  liveCase({
    texts: ru,
    group: "accessory",
    name: "Мундштук персональный Lavart Minor Black",
    brandName: "Lavart",
    price: 480,
    numberOf: 10,
    paragraphs: [
      "На персональном мундштуке Lavart Minor Black чёрные полосы заметны по блеску. Они пересекаются на тёмном фоне над кольцевым выступом.",
      "У Minor Green такой рисунок выделяется за счёт ярко-зелёного цвета. Чёрный мундштук делают из глазурованной глины в Украине.",
      "Если хотите купить мундштук Minor Black с доставкой на дом, вместо отделения выберите курьера Новой почты."
    ],
    passedOver: "Они пересекаются",
    expected:
      "Мундштук персональный Lavart Minor Black — 480 грн. Доставка Новой почтой по Украине. Чёрный мундштук делают из глазурованной глины в Украине."
  }),
  liveCase({
    texts: ru,
    group: "tobacco",
    name: "Безтабачная смесь SWIPE GRAPE JUICE (Виноградный сок) 50 гр.",
    brandName: "Swipe",
    price: 120,
    numberOf: 10,
    paragraphs: [
      "Вкус Swipe Grape Juice (50 г) напоминает виноградный сок. В другом вкусе, Grape Limeade, виноград сочетается с лаймом. У Grape Juice сладость составляет 8 баллов, пряность нулевая.",
      "Это бестабачная смесь для кальяна. В основе фруктовая клетчатка, никотина нет.",
      "Помимо 50 г, Grape Juice фасуют по 100 г и по 250 г.",
      "Продажа только лицам от 18 лет."
    ],
    passedOver: "Это бестабачная смесь",
    expected:
      "Безтабачная смесь SWIPE GRAPE JUICE (Виноградный сок) 50 гр — 120 грн. Доставка Новой почтой по Украине. 18+. В основе фруктовая клетчатка, никотина нет."
  }),
  liveCase({
    texts: uk,
    group: "hookah",
    name: "Шахта кальяну GRAMM Solo Black",
    brandName: "GRAMM",
    price: 2200,
    numberOf: 8,
    paragraphs: [
      "У шахти Gramm Solo Black верхня частина чорна до самої основи з написом SOLO. Нижче видно сріблясту трубку, а шланг і мундштук чорні.",
      "Для цієї моделі використали нержавіючу сталь і поліацеталь. Можна купити шахту Solo Black для кальяну разом зі шлангом і мундштуком, а колбу й чашу підібрати окремо. У коробці також є блюдце, дифузор та ущільнювачі.",
      "У Solo Green мундштук зелений, у Solo Silver сріблястий. Шланг в обох чорний, як і в Black."
    ],
    passedOver: "Нижче видно",
    expected:
      "Шахта кальяну GRAMM Solo Black — 2200 грн. Доставка Новою поштою по Україні. Можна купити шахту Solo Black для кальяну разом зі шлангом і мундштуком, а колбу…"
  }),
  liveCase({
    texts: uk,
    group: "hookah",
    name: "Шахта кальяну Karma 0.1 Black",
    brandName: "Karma",
    price: 6040,
    numberOf: 6,
    paragraphs: [
      "Шахта для кальяну Karma 0.1 Black сідає на колбу через ущільнювач. Він входить до набору разом із чорною шахтою та чашею.",
      "Чорна березова вставка має плавне розширення внизу. Під основою видно сріблясту трубку з нержавіючої сталі. Шланг до шахти добирають окремо, а конектор для нього вже в комплекті. У червоної 0.1 темна тарілка виразніше виділяється на тлі дерева.",
      "Можна купити чорну шахту 0.1 Black, якщо потрібна коротша з моделей 0.0 і 0.1. Її висота 53 см, а Karma 0.0 Black має 72 см."
    ],
    passedOver: "Він входить",
    expected:
      "Шахта кальяну Karma 0.1 Black — 6040 грн. Доставка Новою поштою по Україні. Чорна березова вставка має плавне розширення внизу. Під основою видно сріблясту…"
  }),
  liveCase({
    texts: uk,
    group: "hookah",
    name: "Шахта кальяну Karma 1.2 Brown",
    brandName: "Karma",
    price: 6040,
    numberOf: 7,
    paragraphs: [
      "Під тарілкою коричневої шахти Karma 1.2 Brown видно округле потовщення. Нижче на дерев’яній вставці чергуються широкі краї й звуження.",
      "Дерево в цій серії вкрите захисним лаком. У конструкції є також анодований алюміній, а для внутрішньої трубки виробник використовує нержавіючу сталь.",
      "Висота моделі становить 61 см. Шахту для кальяну 1.2 Brown можна купити під свою колбу. У білої й чорної версій та сама висота. Шланг треба вибрати окремо, конектор для нього вже є в коробці з чашею і тарілкою."
    ],
    passedOver: "Нижче на дерев’яній",
    expected:
      "Шахта кальяну Karma 1.2 Brown — 6040 грн. Доставка Новою поштою по Україні. Висота моделі становить 61 см. Шахту для кальяну 1.2 Brown можна купити під свою…"
  }),
  liveCase({
    texts: uk,
    group: "tobacco",
    name: "Безтютюнова суміш SWIPE Strawberry (Полуниця) 50 гр.",
    brandName: "Swipe",
    price: 120,
    numberOf: 10,
    paragraphs: [
      "У смаку Swipe Strawberry (50 г) немає кислинки. Це стигла полуниця із солодкістю 8 балів. Свіжість та пряність теж мають по 0 балів.",
      "Полуничний смак Strawberry той самий у пачці 100 г і в пачці 250 г.",
      "Ця безтютюнова суміш для кальяну виготовлена на фруктовій клітковині й не містить нікотину.",
      "Продаж лише особам від 18 років."
    ],
    passedOver: "Це стигла полуниця",
    expected:
      "Безтютюнова суміш SWIPE Strawberry (Полуниця) 50 гр — 120 грн. Доставка Новою поштою по Україні. 18+. Полуничний смак Strawberry той самий у пачці 100 г…"
  }),
  liveCase({
    texts: uk,
    group: "tobacco",
    name: "Безтютюнова суміш SWIPE Pink Lemonade (Рожевий лимонад) 250 г",
    brandName: "Swipe",
    price: 350,
    numberOf: 9,
    paragraphs: [
      "Кислість у Swipe Pink Lemonade (250 г) сягає 6 балів. Це безтютюнова суміш для кальяну на основі фруктової клітковини, без нікотину.",
      "У смаку лимонаду поєднуються малина й лимон. Пряності тут немає, а солодкість і свіжість отримали по 2 бали.",
      "Окремо виробник фасує Pink Lemonade по 50 г та по 100 г.",
      "Продаж лише особам від 18 років."
    ],
    passedOver: "Це безтютюнова суміш",
    expected:
      "Безтютюнова суміш SWIPE Pink Lemonade (Рожевий лимонад) 250 г — 350 грн. Доставка Новою поштою по Україні. 18+. У смаку лимонаду поєднуються малина й лимон."
  })
];

const leaningCases = [
  liveCase({
    texts: uk,
    group: "bong",
    name: "Гриндер металевий Champ High Big Shot Ø 63 мм, 4 частини",
    brandName: "Champ High",
    price: 1000,
    numberOf: 5,
    paragraphs: [
      "Гриндер металевий Champ High Big Shot Ø 63 мм, 4 частини — великий металевий подрібнювач для курильних сумішей, у якому ширина камери поєднана з повною чотирисекційною схемою. Він важчий за кишенькові моделі, зате стоїть на столі стійко і перемелює велику порцію за один підхід.",
      "З таким самим діаметром його зручно порівняти з кількома моделями. Dope Bros Lightning теж металевий і чотирисекційний. Champ High Leaf Dollar зроблено з легшого алюмінію, а Champ High Drum має легкий пластиковий корпус."
    ],
    passedOver: "Dope Bros",
    expected: `Гриндер металевий Champ High Big Shot Ø 63 мм, 4 частини — 1000 грн. Доставка Новою поштою по Україні. 18+. ${uk.details}`
  }),
  liveCase({
    texts: ru,
    group: "bong",
    name: "Гриндер металлический Champ High Big Shot Ø 63 мм, 4 части",
    brandName: "Champ High",
    price: 990,
    numberOf: 5,
    paragraphs: [
      "Гриндер металлический Champ High Big Shot Ø 63 мм, 4 части — большой металлический измельчитель для курительных смесей, в котором широкая камера сочетается с полной четырехсекционной схемой. Он тяжелее карманных моделей, зато устойчиво стоит на столе и перемалывает большую порцию за один подход.",
      "С таким же диаметром его удобно сравнить с несколькими моделями. Dope Bros Lightning тоже металлический и четырехсекционный. Champ High Leaf Dollar сделан из более легкого алюминия, а у Champ High Drum легкий пластиковый корпус."
    ],
    passedOver: "Dope Bros",
    expected: `Гриндер металлический Champ High Big Shot Ø 63 мм, 4 части — 990 грн. Доставка Новой почтой по Украине. 18+. ${ru.details}`
  }),
  liveCase({
    texts: uk,
    group: "accessory",
    name: "Чаша для кальяну Tiaga Drops Фіолетовий",
    brandName: "Tiaga",
    price: 360,
    numberOf: 5,
    paragraphs: [
      "Чаша для кальяну Tiaga Drops Фіолетовий має ніжну рожево-бузкову глазур, по якій розкидано дрібні чорні бризки і крапки. Той самий малюнок видно на внутрішніх стінках, а нижня частина ніжки лишається матовою темною глиною з написом TIAGA.",
      "Це найвища чаша Tiaga у нашому каталозі: 10,5 см при діаметрі 6 см. Вузький витягнутий корпус ставиться на шахту як звичайна класична чаша, а в дні по колу розміщено отвори."
    ],
    passedOver: "Той самий малюнок",
    expected:
      "Чаша для кальяну Tiaga Drops Фіолетовий — 360 грн. Доставка Новою поштою по Україні. Вузький витягнутий корпус ставиться на шахту як звичайна класична чаша…"
  }),
  liveCase({
    texts: ru,
    group: "accessory",
    name: "Чаша для кальяна Tiaga Drops Фиолетовый",
    brandName: "Tiaga",
    price: 360,
    numberOf: 5,
    paragraphs: [
      "Чаша для кальяна Tiaga Drops Фиолетовый имеет нежную розово-сиреневую глазурь, по которой разбросаны мелкие черные брызги и точки. Тот же рисунок виден на внутренних стенках, а нижняя часть ножки остается матовой темной глиной с надписью TIAGA.",
      "Это самая высокая чаша Tiaga в нашем каталоге: 10,5 см при диаметре 6 см. Узкий вытянутый корпус ставится на шахту как обычная классическая чаша, а в дне по кругу расположены отверстия."
    ],
    passedOver: "Тот же рисунок",
    expected:
      "Чаша для кальяна Tiaga Drops Фиолетовый — 360 грн. Доставка Новой почтой по Украине. Узкий вытянутый корпус ставится на шахту как обычная классическая чаша…"
  }),
  liveCase({
    texts: ru,
    group: "hookah",
    name: "Шахта кальяна GRAMM Solo Red",
    brandName: "GRAMM",
    price: 1200,
    numberOf: 5,
    paragraphs: [
      "У Gramm Solo Red красный мундштук с чёрным наконечником. Тот же красный цвет повторяется на шахте кальяна между блюдцем и основанием.",
      "У Blue мундштук синий, у Green зелёный. Шланг у всех трёх чёрный."
    ],
    passedOver: "Тот же красный",
    expected:
      "Шахта кальяна GRAMM Solo Red — 1200 грн. Доставка Новой почтой по Украине. У Blue мундштук синий, у Green зелёный. Шланг у всех трёх чёрный."
  })
];

const pronounsCases = [
  liveCase({
    texts: uk,
    group: "accessory",
    name: "Колба для кальяну Gorilla Craft Black and Green",
    brandName: "Gorilla",
    price: 690,
    numberOf: 10,
    paragraphs: [
      "Колба для кальяну Gorilla Craft Black and Green належить до моделі Craft українського бренду Gorilla. Форма у неї краплеподібна, дно масивне, а колір поєднує чорний і зелений.",
      "Внутрішня висота колби 23,5 см, загальна 26 см. Шийка має внутрішній діаметр 4,5 см і зовнішній 6,9 см, шахта тримається в ній на ущільнювачі. Якщо ущільнювач вашої шахти розрахований на інший отвір, підходящий є в розділі ущільнювачів."
    ],
    passedOver: "Форма у неї",
    expected:
      "Колба для кальяну Gorilla Craft Black and Green — 690 грн. Доставка Новою поштою по Україні. Внутрішня висота колби 23,5 см, загальна 26 см."
  }),
  liveCase({
    texts: uk,
    group: "hookah",
    name: "Шахта кальяну Hornet B Червоний",
    brandName: "Hornet",
    price: 1699,
    numberOf: 10,
    paragraphs: [
      "Шахта кальяну Hornet B Червоний прикрашена червоним полум’ям, яке проходить уздовж усього корпусу. Під неї підходить колба Yahya Craft Mini; шланг Soft Touch і дифузор уже є в наборі.",
      "Колбу й чашу до Hornet B підбирають окремо.",
      "Замовити шахту кальяну Hornet B у кольорі «Червоний» можна в інтернет-магазині Hookah Store з доставкою по всій Україні. Інші кольори Hornet B можна обрати на цій сторінці."
    ],
    passedOver: "Під неї",
    expected:
      "Шахта кальяну Hornet B Червоний — 1699 грн. Доставка Новою поштою по Україні. Колбу й чашу до Hornet B підбирають окремо. Замовити шахту кальяну Hornet B…"
  }),
  liveCase({
    texts: ru,
    group: "hookah",
    name: "Шахта кальяна Hornet B Красный",
    brandName: "Hornet",
    price: 1699,
    numberOf: 10,
    paragraphs: [
      "Шахта кальяна Hornet B Красный украшена красным пламенем, которое проходит вдоль всего корпуса. К ней подходит колба Yahya Craft Mini; шланг Soft Touch и диффузор уже есть в наборе.",
      "Колбу и чашу к Hornet B подбирают отдельно.",
      "Заказать шахту кальяна Hornet B в цвете «Красный» можно в интернет-магазине Hookah Store с доставкой по всей Украине. Другие цвета Hornet B можно выбрать на этой странице."
    ],
    passedOver: "К ней",
    expected:
      "Шахта кальяна Hornet B Красный — 1699 грн. Доставка Новой почтой по Украине. Колбу и чашу к Hornet B подбирают отдельно. Заказать шахту кальяна Hornet B…"
  }),
  liveCase({
    texts: ru,
    group: "hookah",
    name: "Кальян HOOKAH BMW X5 Black",
    brandName: "HOOKAH",
    price: 3100,
    numberOf: 1,
    paragraphs: [
      "У кальяна HOOKAH BMW X5 Black тёмная рельефная колба с широким дном и узким горлом. Над ней прямая чёрная шахта. Высота кальяна 60 см.",
      "Сердечник шахты и трубка, которая опускается в воду, сделаны из нержавеющей стали. В месте соединения с колбой стоит уплотнитель.",
      "Купить кальян BMW X5 Black можно вместе с чашей и щипцами для угля. В коробке также есть силиконовый шланг с мундштуком. Сравнить расцветки можно на фото синего BMW X5 и красного."
    ],
    passedOver: "Над ней",
    expected:
      "Кальян HOOKAH BMW X5 Black — 3100 грн. Доставка Новой почтой по Украине. Высота кальяна 60 см. Сердечник шахты и трубка, которая опускается в воду, сделаны…"
  }),
  liveCase({
    texts: ru,
    group: "hookah",
    name: "Шахта кальяна Replica Misha Small Black",
    brandName: "Replica",
    price: 1780,
    numberOf: 1,
    paragraphs: [
      "У Replica Misha Small Black прямая чёрная шахта из нержавеющей стали. Сверху на ней расположена широкая плоская тарелка с подвеской в виде медвежонка.",
      "В наборе есть шланг, мундштук с чёрной вставкой и уплотнители для колбы и чаши. Чаша и колба в перечне комплектации не указаны. Перед тем как купить шахту кальяна Misha Small, уточните у менеджера, входит ли в набор колба.",
      "Сравнить чёрную шахту с синей можно на фото Misha Small Blue."
    ],
    passedOver: "Сверху на ней",
    expected:
      "Шахта кальяна Replica Misha Small Black — 1780 грн. Доставка Новой почтой по Украине. В наборе есть шланг, мундштук с чёрной вставкой и уплотнители для колбы…"
  }),
  liveCase({
    texts: uk,
    group: "bong",
    name: "Трубка скляна MISTIQ 10 см, колір в асортименті",
    brandName: "MISTIQ",
    price: 280,
    numberOf: 10,
    paragraphs: [
      "Трубка скляна MISTIQ 10 см, колір в асортименті — гладка скляна трубка MISTIQ для курильних сумішей. Колір у неї в асортименті, тому відтінок вашої трубки може відрізнятися від фото. Довжина 10 см.",
      "Ця трубка гладка, без фігурних деталей, тому її легко мити. Тієї ж довжини MISTIQ 10 см у формі оленя і MISTIQ 10 см у формі слона зроблені у вигляді тварин.",
      "Для трав'яних сумішей підходить не лише трубка. Хтось віддає перевагу готовим конусам, наприклад Dutch Cones Blue King Size, а інші варіанти зібрані в розділі папір і конуси. Скляну трубку на відміну від паперу використовують багато разів, її достатньо мити спиртом із сіллю. Інші моделі шукайте серед скляних трубок."
    ],
    passedOver: "Колір у неї",
    expected:
      "Трубка скляна MISTIQ 10 см, колір в асортименті — 280 грн. Доставка Новою поштою по Україні. 18+. Довжина 10 см. Ця трубка гладка, без фігурних деталей, тому…"
  }),
  liveCase({
    texts: uk,
    group: "accessory",
    name: "Регулятор жару (калауд) Yahya Ignis",
    brandName: "YAHYA",
    price: 130,
    numberOf: 6,
    paragraphs: [
      "Регулятор жару Yahya Ignis — це ефективний та зручний аксесуар для кальяну, що забезпечує контроль температури вугілля під час куріння. Завдяки йому можна уникнути перегріву чаші та забезпечити рівномірне розподілення тепла. Це дозволяє зберегти смак тютюну і отримати більш приємне куріння без ризику спалити суміш.",
      "Виготовлений з високоякісного алюмінію, Yahya Ignis має високу термостійкість, що робить його надійним при частому використанні. Алюміній відомий своєю легкістю, тому пристрій не додає зайвої ваги до кальяну, що є додатковою перевагою для користувачів, які шукають практичність. Конструкція цього регулятора розроблена таким чином, що дозволяє користувачеві зручно регулювати кількість тепла, яке передається до чаші."
    ],
    passedOver: "Завдяки йому",
    expected:
      "Регулятор жару (калауд) Yahya Ignis — 130 грн. Доставка Новою поштою по Україні. Характеристики й фото — на сторінці товару."
  }),
  liveCase({
    texts: ru,
    group: "accessory",
    name: "Регулятор жара (калауд) Yahya Ignis",
    brandName: "YAHYA",
    price: 130,
    numberOf: 6,
    paragraphs: [
      "Регулятор жара Yahya Ignis — это эффективный и удобный аксессуар для кальяна, который обеспечивает контроль температуры угля во время курения. Благодаря ему можно избежать перегрева чаши и обеспечить равномерное распределение тепла. Это позволяет сохранить вкус табака и получить более приятное курение без риска сжечь смесь.",
      "Изготовленный из высококачественного алюминия, Yahya Ignis обладает высокой термостойкостью, что делает его надежным при частом использовании. Алюминий известен своей легкостью, поэтому устройство не добавляет лишнего веса к кальяну, что является дополнительным преимуществом для пользователей, ищущих практичность. Конструкция этого регулятора разработана таким образом, что позволяет пользователю удобно регулировать количество тепла, передаваемого к чаше."
    ],
    passedOver: "Благодаря ему",
    expected:
      "Регулятор жара (калауд) Yahya Ignis — 130 грн. Доставка Новой почтой по Украине. Характеристики и фото — на странице товара."
  }),
  liveCase({
    texts: ru,
    group: "bong",
    name: "Бонг стеклянный Micro 10 см, Ø 28 мм, шлиф 14,5 мм",
    brandName: "Micro",
    price: 297,
    numberOf: 10,
    paragraphs: [
      "Бонг стеклянный Micro 10 см, Ø 28 мм, шлиф 14,5 мм — миниатюрный стеклянный бонг высотой 10 см с колбой 28 мм и шлифом 14,5 мм. При таком размере у него стандартный шлиф, поэтому к нему подходят обычные сменные чаши. Перколятора, шипов и кикера нет.",
      "У многих карманных бонгов чаша фиксированная, и если она треснет, приходится менять весь бонг. Здесь чашу на 14,5 мм просто вынимают и заменяют. Например, чаша с малым отверстием задерживает мелкую смесь, а запасная чаша позволяет мыть одну, пока пользуетесь другой."
    ],
    passedOver: "При таком размере",
    expected:
      "Бонг стеклянный Micro 10 см, Ø 28 мм, шлиф 14,5 мм — 297 грн. Доставка Новой почтой по Украине. 18+. Перколятора, шипов и кикера нет. У многих карманных бонгов…"
  })
];

const ownNounCases = [
  liveCase({
    texts: uk,
    group: "accessory",
    name: "Ущільнювач під шланг YAHYA Black",
    brandName: "YAHYA",
    price: 39,
    numberOf: 0,
    paragraphs: [
      "Ущільнювач під шланг YAHYA Black закриває з'єднання шланга з шахтою. Це чорний силіконовий ущільнювач із зовнішнім діаметром 1,5 см, внутрішнім 1 см і висотою 2 см.",
      "Замовити ущільнювач під шланг YAHYA Black можна в інтернет-магазині Hookah Store з доставкою по всій Україні."
    ],
    passedOver: undefined,
    expected:
      "Ущільнювач під шланг YAHYA Black: ціна 39 грн, зараз немає в наявності. Це чорний силіконовий ущільнювач із зовнішнім діаметром 1,5 см, внутрішнім 1 см…"
  }),
  liveCase({
    texts: ru,
    group: "accessory",
    name: "Чёрная корзина для угля Hornet Big",
    brandName: "Hornet",
    price: 649,
    numberOf: 10,
    paragraphs: [
      "Диаметр Hornet Big — 17,5 см, высота — 55 см. Это самая большая корзина среди моделей Big, Classic и Small."
    ],
    passedOver: undefined,
    expected:
      "Чёрная корзина для угля Hornet Big — 649 грн. Доставка Новой почтой по Украине. Это самая большая корзина среди моделей Big, Classic и Small."
  }),
  liveCase({
    texts: ru,
    group: "accessory",
    name: "Уплотнитель под подсветку YAHYA LED",
    brandName: "YAHYA",
    price: 45,
    numberOf: 10,
    paragraphs: [
      "Уплотнитель под подсветку YAHYA LED предназначен для LED-подсветки колбы кальяна. Это силиконовый уплотнитель американской марки YAHYA, практичный в использовании и уходе.",
      "Заказать уплотнитель под подсветку YAHYA LED можно в интернет-магазине Hookah Store с доставкой по всей Украине."
    ],
    passedOver: undefined,
    expected:
      "Уплотнитель под подсветку YAHYA LED — 45 грн. Доставка Новой почтой по Украине. Это силиконовый уплотнитель американской марки YAHYA, практичный…"
  }),
  liveCase({
    texts: uk,
    group: "hookah",
    name: "Кальян HOOKAH Magnum Green",
    brandName: "HOOKAH",
    price: 1740,
    numberOf: 1,
    paragraphs: [
      "У кальяні HOOKAH Magnum Green алюмінієву шахту доповнюють колба та шланг із пружиною біля конектора. До цієї моделі вже підібрано чашу, мундштук та ущільнювачі. Щипці для вугілля також є в коробці."
    ],
    passedOver: undefined,
    expected:
      "Кальян HOOKAH Magnum Green — 1740 грн. Доставка Новою поштою по Україні. До цієї моделі вже підібрано чашу, мундштук та ущільнювачі. Щипці для вугілля також…"
  })
];

const laterCases = [
  liveCase({
    texts: uk,
    group: "accessory",
    name: "Колба для кальяну Gorilla Bell Black and Red",
    brandName: "Gorilla",
    price: 670,
    numberOf: 10,
    paragraphs: [
      "Колба для кальяну Gorilla Bell Black and Red виготовлена в Україні і поєднує чорний та червоний. Її внутрішня висота 28 см, шийка 4,5 см всередині і 6,9 см зовні.",
      "Шахту в цій колбі тримає ущільнювач. Якщо ваш розрахований на ширшу або вужчу шийку, підберіть ущільнювач для кальяну під отвір 4,5 см.",
      "Червоний на чорному поєднується з чорною шахтою і червоними аксесуарами, наприклад шлангом чи мундштуком. Нейтральніший варіант цієї моделі є в Gorilla Bell Black and White, а синій замість червоного має Bell Black and Blue."
    ],
    passedOver: "Якщо ваш",
    expected:
      "Колба для кальяну Gorilla Bell Black and Red — 670 грн. Доставка Новою поштою по Україні. Червоний на чорному поєднується з чорною шахтою і червоними…"
  }),
  liveCase({
    texts: ru,
    group: "accessory",
    name: "Колба для кальяна Gorilla Bell Black and Red",
    brandName: "Gorilla",
    price: 670,
    numberOf: 10,
    paragraphs: [
      "Колба для кальяна Gorilla Bell Black and Red произведена в Украине и сочетает черный и красный. Ее внутренняя высота 28 см, горлышко 4,5 см внутри и 6,9 см снаружи.",
      "Шахту в этой колбе держит уплотнитель. Если ваш рассчитан на более широкое или узкое горлышко, подберите уплотнитель для кальяна под отверстие 4,5 см.",
      "Красный на черном сочетается с черной шахтой и красными аксессуарами, например шлангом или мундштуком. Более нейтральный вариант этой модели есть в Gorilla Bell Black and White, а синий вместо красного имеет Bell Black and Blue."
    ],
    passedOver: "Если ваш",
    expected:
      "Колба для кальяна Gorilla Bell Black and Red — 670 грн. Доставка Новой почтой по Украине. Красный на черном сочетается с черной шахтой и красными аксессуарами…"
  }),
  liveCase({
    texts: uk,
    group: "accessory",
    name: "Чаша для кальяну Gusto Bowls Turkish v2.0 Black",
    brandName: "Gusto Bowls",
    price: 340,
    numberOf: 10,
    paragraphs: [
      "Чаша для кальяну Gusto Bowls Turkish v2.0 Black зроблена з глини в Україні, висота 8,5 см, колір чорний. За типом це класична чаша.",
      "Перша Gusto Bowls Turkish нижча, 7 см, і належить до турок. Версія 2.0 вища на півтора сантиметра. Чорна чаша не контрастує з темною шахтою і менше показує нагар. Для темного кальяну це спокійний варіант без яскравих акцентів.",
      "Чашу накривають фольгою або калаудом, варіанти пристроїв є серед калаудів для кальяну. Свої чаші Gusto Bowls, за словами бренду, формує на гончарному крузі. Колір і висота 8,5 см стосуються саме версії 2.0 Black."
    ],
    passedOver: "Перша Gusto",
    expected:
      "Чаша для кальяну Gusto Bowls Turkish v2.0 Black — 340 грн. Доставка Новою поштою по Україні. Чорна чаша не контрастує з темною шахтою і менше показує нагар."
  }),
  liveCase({
    texts: ru,
    group: "accessory",
    name: "Чаша для кальяна Gusto Bowls Turkish v2.0 Black",
    brandName: "Gusto Bowls",
    price: 340,
    numberOf: 10,
    paragraphs: [
      "Чаша для кальяна Gusto Bowls Turkish v2.0 Black сделана из глины в Украине, высота 8,5 см, цвет черный. По типу это классическая чаша.",
      "Первая Gusto Bowls Turkish ниже, 7 см, и относится к туркам. Версия 2.0 выше на полтора сантиметра. Черная чаша не контрастирует с темной шахтой и меньше показывает нагар. Для темного кальяна это спокойный вариант без ярких акцентов.",
      "Чашу накрывают фольгой или калаудом, варианты устройств есть среди калаудов для кальяна. Свои чаши Gusto Bowls, по словам бренда, формирует на гончарном круге. Цвет и высота 8,5 см относятся именно к версии 2.0 Black."
    ],
    passedOver: "Первая Gusto",
    expected:
      "Чаша для кальяна Gusto Bowls Turkish v2.0 Black — 340 грн. Доставка Новой почтой по Украине. Черная чаша не контрастирует с темной шахтой и меньше показывает…"
  }),
  liveCase({
    texts: uk,
    group: "hookah",
    name: "Шахта кальяну Karma 1.2 White",
    brandName: "Karma",
    price: 6040,
    numberOf: 6,
    paragraphs: [
      "Разом із білою шахтою Karma 1.2 White ви отримаєте чашу та два ущільнювачі. Один потрібен для чаші, другий для колби кальяну.",
      "Між чорною тарілкою й основою видно біле дерево з округлими виступами. Для порівняння кольору є коричнева модель 1.2.",
      "Висота цієї моделі становить 61 см. Купити білу шахту 1.2 варто, якщо модель заввишки 72 см для вас зависока. Це Karma 1.1 White, у якої довша рельєфна частина та більше виступів."
    ],
    passedOver: "Один потрібен",
    expected:
      "Шахта кальяну Karma 1.2 White — 6040 грн. Доставка Новою поштою по Україні. Між чорною тарілкою й основою видно біле дерево з округлими виступами."
  }),
  liveCase({
    texts: ru,
    group: "hookah",
    name: "Шахта кальяна Karma 0.1 Epoxy White",
    brandName: "Karma",
    price: 8130,
    numberOf: 3,
    paragraphs: [
      "К шахте Karma 0.1 Epoxy White с белой фигурной вставкой прилагаются два уплотнителя. Один соединяет шахту с колбой, второй держит чашу.",
      "Узкая вверху вставка расширяется книзу, по краям белой полосы видно дерево. Вставку Epoxy делают из ореха и белой эпоксидной смолы, а затем покрывают защитным лаком. Другой рисунок дерева можно рассмотреть у версии Epoxy Walnut.",
      "Высота модели 53 см. Решая, купить шахту для кальяна Epoxy White или однотонную чёрную 0.1 той же высоты, смотрите на вставку: у белой дерево сочетается со смолой, у чёрной она целиком берёзовая. К белой шахте прилагаются чаша и блюдце, колба продаётся отдельно."
    ],
    passedOver: "Один соединяет",
    expected:
      "Шахта кальяна Karma 0.1 Epoxy White — 8130 грн. Доставка Новой почтой по Украине. Узкая вверху вставка расширяется книзу, по краям белой полосы видно дерево."
  }),
  liveCase({
    texts: uk,
    group: "hookah",
    name: "Шахта кальяну Moze Sphere Blurry Neptune",
    brandName: "Moze",
    price: 11820,
    numberOf: 1,
    paragraphs: [
      "Шахту Moze Sphere Blurry Neptune можна впізнати за сферичною вставкою з епоксидної смоли з характерним для цієї версії малюнком. У конструкції також використано дерево, сталь і поліацеталь. Це комплект шахти з дифузором і мундштуком, колбу до нього підбирають окремо."
    ],
    passedOver: undefined,
    expected:
      "Шахта кальяну Moze Sphere Blurry Neptune — 11820 грн. Доставка Новою поштою по Україні. У конструкції також використано дерево, сталь і поліацеталь."
  }),
  liveCase({
    texts: uk,
    group: "bong",
    name: "Перехідник для бонга Grace Glass Socket Male, шліф 14,5/14,5 мм",
    brandName: "Grace Glass",
    price: 469,
    numberOf: 10,
    paragraphs: [
      "Перехідник для бонга Grace Glass Socket Male, шліф 14,5/14,5 мм — скляний перехідник Grace Glass з двома зовнішніми шліфами по 14,5 мм. Він з'єднує дві деталі, у яких гніздо «мама», наприклад бонг і аксесуар із таким самим внутрішнім шліфом.",
      "«Тато» — це зовнішній конус, який входить у гніздо, «мама» — саме гніздо. Перехідник «тато – тато» потрібен, коли обидві деталі мають гнізда і напряму їх не з'єднати. Діаметр має збігатися з обох боків, тому цей перехідник працює лише з гніздами 14,5 мм. Для великих гнізд Grace Glass робить Socket Male 10 см на 18,8/18,8 мм."
    ],
    passedOver: undefined,
    expected:
      "Перехідник для бонга Grace Glass Socket Male, шліф 14,5/14,5 мм — 469 грн. Доставка Новою поштою по Україні. 18+. «Тато» — це зовнішній конус, який входить…"
  }),
  liveCase({
    texts: uk,
    group: "accessory",
    name: "Колба для кальяну Yahya R200",
    brandName: "YAHYA",
    price: 705,
    numberOf: 0,
    paragraphs: [
      "Колба Yahya R200 — це якісний елемент для кальяну, створений для справжніх цінителів диму та естетики. Вона виготовлена зі скла, що забезпечує довговічність та відмінну фільтрацію диму. Завдяки цьому матеріалу колба стійка до впливу високих температур і є надійною навіть при частому використанні. Скляні колби мають ще одну велику перевагу — вони легко очищаються після кожного використання, що полегшує догляд за кальяном та зберігає його привабливий вигляд на тривалий час."
    ],
    passedOver: "Завдяки цьому матеріалу",
    expected:
      "Колба для кальяну Yahya R200: ціна 705 грн, зараз немає в наявності. Доставка Новою поштою по Україні після надходження."
  }),
  liveCase({
    texts: ru,
    group: "bong",
    name: "Трубка металлическая Champ High Metal Pipe 11 см",
    brandName: "Champ High",
    price: 275,
    numberOf: 10,
    paragraphs: [
      "Трубка металлическая Champ High Metal Pipe 11 см — металлическая трубка Champ High для травяных смесей, на 2,5 см длиннее металлической MISTIQ 8,5 см. Ей не страшны падения, а длина 11 см дает дыму немного времени остыть.",
      "Стеклянная трубка той же длины, например желтая MISTIQ 11 см, дает более чистый вкус и показывает, когда ее пора мыть. Металлическая выдержит падение на плитку и поездку в рюкзаке, но сильнее нагревается у чаши, поэтому ее держат ближе к мундштуку. Оба варианта чистят изопропиловым спиртом."
    ],
    passedOver: "Стеклянная трубка той же",
    expected:
      "Трубка металлическая Champ High Metal Pipe 11 см — 275 грн. Доставка Новой почтой по Украине. 18+. Металлическая выдержит падение на плитку и поездку…"
  })
];

const describeCase = ({ texts, adult, product }) =>
  buildProductDescription(texts, product, { adult });

const checkCases = (cases) => {
  for (const { passedOver, expected, ...rest } of cases) {
    const description = describeCase(rest);
    assert.equal(description, expected);
    if (passedOver) assert.ok(!description.includes(passedOver), description);
    assert.ok(description.length <= PRODUCT_DESCRIPTION_LIMIT, description);
  }
};

test("a sentence that leans on a passed-over one by «too» or «the same» does not open the details", () => {
  checkCases(leaningCases);
});

test("a pronoun in any case, also after a preposition, points back", () => {
  checkCases(pronounsCases);
});

test("a sentence that names the product itself opens the details when nothing else stands alone", () => {
  checkCases(ownNounCases);
  for (const { texts, product } of ownNounCases)
    assert.ok(!describeCase({ texts, product }).endsWith(texts.details));
});

test("a sentence that is only half of a comparison or a list does not open the details", () => {
  checkCases(laterCases);
});

test("a demonstrative counts as the product's own only when the product's noun follows it", () => {
  const name = "Колба для кальяну Craft Black";
  const details = (markdown, texts = uk) =>
    buildProductDescription(
      texts,
      product({
        name: texts === uk ? name : "Колба для кальяна Craft Black",
        descriptionMarkdown: markdown
      })
    );
  assert.equal(
    details(
      "Колба для кальяну Craft Black має висоту 28 см. Ця колба підходить до будь-якої шахти з ущільнювачем."
    ),
    `${name} — 600 грн. Доставка Новою поштою по Україні. Ця колба підходить до будь-якої шахти з ущільнювачем.`
  );
  assert.ok(
    details(
      "Колба для кальяну Craft Black має висоту 28 см. Завдяки цьому матеріалу колба стійка до перегріву і температур."
    ).endsWith(uk.details)
  );
  assert.ok(
    details(
      "Колба для кальяну Craft Black має висоту 28 см. Це на 7 см менше, ніж у синьої моделі Craft Blue."
    ).endsWith(uk.details)
  );
  assert.ok(
    details(
      "Колба для кальяна Craft Black имеет высоту 28 см. Эта колба подходит к любой шахте с уплотнителем.",
      ru
    ).includes("Эта колба подходит")
  );
});

test("a description never opens with a sentence that points back at a passed-over one", () => {
  for (const { texts, adult, product, passedOver, expected } of liveCases) {
    const description = buildProductDescription(texts, product, { adult });
    assert.equal(description, expected);
    assert.ok(!description.includes(passedOver), description);
    assert.ok(description.length <= PRODUCT_DESCRIPTION_LIMIT, description);
  }
});

test("a first sentence that fits keeps its description whatever follows it", () => {
  const name = "Колба для кальяну Craft Black";
  const fits = buildProductDescription(
    uk,
    product({
      descriptionMarkdown:
        "Колба з товстого скла, висота 28 см. Вона має широке дно і шийку під ущільнювач."
    })
  );
  assert.equal(
    fits,
    `${name} — 600 грн. Доставка Новою поштою по Україні. Колба з товстого скла, висота 28 см. Вона має широке дно і шийку під ущільнювач.`
  );
  const cut = buildProductDescription(
    uk,
    product({
      descriptionMarkdown:
        "Колба з товстого прозорого боросилікатного скла для кальяну з широким дном і шийкою під ущільнювач. Вона легко миється."
    })
  );
  assert.equal(
    cut,
    `${name} — 600 грн. Доставка Новою поштою по Україні. Колба з товстого прозорого боросилікатного скла для кальяну з широким дном і шийкою…`
  );
  const pointing = buildProductDescription(
    uk,
    product({
      descriptionMarkdown:
        "Це колба з товстого скла і широким дном. Вона легко миється."
    })
  );
  assert.equal(
    pointing,
    `${name} — 600 грн. Доставка Новою поштою по Україні. Це колба з товстого скла і широким дном. Вона легко миється.`
  );
  const later = buildProductDescription(
    uk,
    product({
      descriptionMarkdown:
        "Колба для кальяну Craft Black має висоту 28 см. Шийка під ущільнювач і товсте скло. Вона легко миється."
    })
  );
  assert.equal(
    later,
    `${name} — 600 грн. Доставка Новою поштою по Україні. Шийка під ущільнювач і товсте скло. Вона легко миється.`
  );
});

test("when every later sentence points back the generic details line follows", () => {
  for (const [texts, name, markdown] of [
    [
      uk,
      "Колба для кальяну Craft Black",
      "Колба для кальяну Craft Black має висоту 28 см. Вона зроблена з товстого скла. Також є широке дно для стійкості. Вона підходить для будь-якої шахти."
    ],
    [
      ru,
      "Колба для кальяна Craft Black",
      "Колба для кальяна Craft Black имеет высоту 28 см. Она сделана из толстого стекла. Также есть широкое дно для устойчивости. Она подходит для любой шахты."
    ]
  ]) {
    const description = buildProductDescription(
      texts,
      product({ name, descriptionMarkdown: markdown })
    );
    assert.ok(description.endsWith(` ${texts.details}`), description);
    assert.doesNotMatch(description, /Вона|Она|Також|Также/);
  }
});

test("the age notice and the out-of-stock wording stay when details give way", () => {
  const dependent =
    "Колба для кальяну Craft Black має висоту 28 см. Вона зроблена з товстого скла. Також є широке дно для стійкості.";
  const adult = buildProductDescription(
    uk,
    product({ descriptionMarkdown: dependent }),
    { adult: true }
  );
  assert.equal(
    adult,
    `Колба для кальяну Craft Black — 600 грн. Доставка Новою поштою по Україні. 18+. ${uk.details}`
  );
  const soldOut = buildProductDescription(
    uk,
    product({ numberOf: 0, descriptionMarkdown: dependent })
  );
  assert.equal(
    soldOut,
    `Колба для кальяну Craft Black: ціна 600 грн, зараз немає в наявності. ${uk.restockDelivery}`
  );
  const ownDetails = buildProductDescription(
    uk,
    product({
      numberOf: 0,
      descriptionMarkdown:
        "Колба для кальяну Craft Black має висоту 28 см. Шийка під ущільнювач і товсте скло."
    })
  );
  assert.equal(
    ownDetails,
    "Колба для кальяну Craft Black: ціна 600 грн, зараз немає в наявності. Шийка під ущільнювач і товсте скло."
  );
});

test("the words that point back are listed in both locales", () => {
  const keys = [
    "referringWords",
    "demonstrativeWords",
    "additiveWords",
    "productWords",
    "connectiveWords"
  ];
  for (const texts of [uk, ru]) {
    for (const key of keys) {
      const list = texts[key].split(" ");
      assert.ok(list.length >= (key === "additiveWords" ? 1 : 2), key);
      assert.equal(new Set(list).size, list.length, key);
      for (const word of list) assert.equal(word, word.toLowerCase(), word);
    }
    const referring = new Set(texts.referringWords.split(" "));
    for (const word of texts.demonstrativeWords.split(" "))
      assert.ok(!referring.has(word), word);
    const phrases = texts.differencePhrases.split(",");
    assert.equal(new Set(phrases).size, phrases.length);
    for (const phrase of phrases) assert.match(phrase, /^\S+ \S+$/u);
  }
  const listed = (texts, key) => new Set(texts[key].split(" "));
  for (const word of [
    "він",
    "його",
    "йому",
    "нього",
    "її",
    "неї",
    "їй",
    "їх",
    "них",
    "ваш",
    "перша",
    "тієї"
  ])
    assert.ok(listed(uk, "referringWords").has(word), word);
  for (const word of [
    "он",
    "его",
    "ему",
    "него",
    "ее",
    "ей",
    "ней",
    "их",
    "них",
    "ваш",
    "первая",
    "той"
  ])
    assert.ok(listed(ru, "referringWords").has(word), word);
  for (const word of ["це", "цей", "цій"])
    assert.ok(listed(uk, "demonstrativeWords").has(word), word);
  for (const word of ["это", "этот", "этой"])
    assert.ok(listed(ru, "demonstrativeWords").has(word), word);
  assert.ok(listed(uk, "additiveWords").has("також"));
  assert.ok(listed(ru, "additiveWords").has("также"));
  assert.ok(listed(uk, "referringWords").has("теж"));
  assert.ok(listed(ru, "referringWords").has("тоже"));
  assert.ok(listed(uk, "connectiveWords").has("той"));
  assert.ok(listed(ru, "connectiveWords").has("тот"));
});

test("a comparison or a product noun in another case is recognised, a plain adjective is not", () => {
  const details = (markdown, texts = uk) =>
    buildProductDescription(
      texts,
      product({
        name:
          texts === uk
            ? "Колба для кальяну Craft Black"
            : "Колба для кальяна Craft Black",
        descriptionMarkdown: markdown
      })
    );
  assert.ok(
    details(
      "Колба для кальяну Craft Black має висоту 28 см. Коротші на 3 см колби не підходять до цієї шахти."
    ).endsWith(uk.details)
  );
  assert.ok(
    details(
      "Колба для кальяну Craft Black має висоту 28 см. Цього виробу вистачає на кілька років щоденного курління."
    ).includes("Цього виробу вистачає")
  );
  assert.ok(
    details(
      "Колба для кальяна Craft Black имеет высоту 28 см. Уплотнитель уже на горлышке и сидит плотно.",
      ru
    ).includes("Уплотнитель уже на горлышке")
  );
  assert.ok(
    details(
      "Колба для кальяну Craft Black має висоту 28 см. Один ущільнювач з'єднує шахту з колбою, другий тримає чашу. Шийка колби широка й товста."
    ).endsWith("Шийка колби широка й товста.")
  );
});

test("a cut summary keeps its ellipsis when its last sentence is used whole", () => {
  const description = buildProductDescription(ru, {
    name: "Чаша для кальяна Embery JS-Funnel Bowl glased 23 white-magic",
    brand: brand("Embery"),
    price: 465,
    numberOf: 0,
    descriptionMarkdown: [
      "Чаша для кальяна Embery JS Funnel Bowl Glased 23 White Magic — это стильный и функциональный аксессуар, который сделает курение кальяна еще более приятным и удобным. Изготовленная из высококачественной глины, эта чаша обеспечивает равномерный прогрев табака, что позволяет получить насыщенный и стабильный вкус в процессе курения.",
      "Особенность модели — форма фанела, которая способствует равномерному прогреву, сохраняя вкусовые качества табака. Благодаря такой конструкции не только улучшается дымность, но и снижается вероятность перегрева табака, что позволяет продлить сеанс курения без потери вкуса. Подходит для различных типов табаков, что делает чашу универсальной для разных предпочтений пользователей."
    ].join("\n\n")
  });
  assert.equal(
    description,
    "Чаша для кальяна Embery JS-Funnel Bowl glased 23 white-magic: цена 465 грн, сейчас нет в наличии. Особенность модели — форма фанела, которая способствует…"
  );
});
