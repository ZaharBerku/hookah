import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const { createTranslator } = appRequire("next-intl");
const messages = {
  uk: appRequire("./messages/uk.json"),
  ru: appRequire("./messages/ru.json")
};
const { brandListingHeading } = createLoader({
  "next-intl/server": {
    getMessages: async ({ locale }) => messages[locale],
    getTranslations: async ({ locale, namespace }) =>
      createTranslator({ locale, namespace, messages: messages[locale] })
  },
  "next/navigation": {
    notFound: () => {
      throw new Error("NEXT_NOT_FOUND");
    }
  }
})(resolve(src, "lib/brandListingHeading.ts"));

const cases = [
  [
    "accessory/kolbi/yahya",
    "YAHYA",
    "Колби YAHYA для кальяну",
    "Колбы YAHYA для кальяна"
  ],
  [
    "accessory/kolbi/pid-ushchilnyuvach/yahya",
    "YAHYA",
    "Колби YAHYA для кальяну під ущільнювач",
    "Колбы YAHYA для кальяна под уплотнитель"
  ],
  [
    "accessory/kolbi/pid-rizbu-ta-klik/yahya",
    "YAHYA",
    "Колби YAHYA для кальяну під різьбу та клік",
    "Колбы YAHYA для кальяна под резьбу и клик"
  ],
  [
    "accessory/chasha/hlyniani/gorilla",
    "Gorilla",
    "Глиняні чаші Gorilla для кальяну",
    "Глиняные чаши Gorilla для кальяна"
  ],
  [
    "accessory/chasha/elektronni/gorilla",
    "Gorilla",
    "Електронні чаші Gorilla для кальяну",
    "Электронные чаши Gorilla для кальяна"
  ],
  [
    "accessory/chasha/sylikonovi/gorilla",
    "Gorilla",
    "Силіконові чаші Gorilla для кальяну",
    "Силиконовые чаши Gorilla для кальяна"
  ],
  [
    "accessory/mundshtuki/z-oholodzhuvachem/yahya",
    "YAHYA",
    "Мундштуки YAHYA для кальяну з охолоджувачем",
    "Мундштуки YAHYA для кальяна с охладителем"
  ],
  [
    "accessory/shlangi/z-oholodzhuvachem/yahya",
    "YAHYA",
    "Шланги YAHYA для кальяну з охолоджувачем",
    "Шланги YAHYA для кальяна с охладителем"
  ],
  [
    "coal/kokosove/coaleco",
    "COALECO",
    "Кокосове вугілля COALECO для кальяну",
    "Кокосовый уголь COALECO для кальяна"
  ],
  [
    "accessory/kalaudi/kaloud",
    "Kaloud",
    "Калауд Kaloud (калуд) для кальяну",
    "Калауд Kaloud (калуд) для кальяна"
  ],
  [
    "accessory/kalaudi/yahya",
    "YAHYA",
    "Калауди YAHYA для кальяну",
    "Калауды YAHYA для кальяна"
  ],
  [
    "accessory/chasha/karma",
    "Karma",
    "Чаші Karma (Карма) для кальяну",
    "Чаши Karma (Карма) для кальяна"
  ],
  [
    "accessory/shlangi/hookah-store",
    "Hookah Store",
    "Шланги для кальяну без бренду",
    "Шланги для кальяна без бренда"
  ],
  [
    "accessory/shhipczi/hookah-store",
    "Hookah Store",
    "Щипці без бренду для кальянів",
    "Щипцы без бренда для кальянов"
  ],
  ...[
    ["boko", "BOKO"],
    ["embery", "Embery"],
    ["hornet", "Hornet"],
    ["storm", "Storm Hookah"],
    ["torch", "Torch"],
    ["vida", "Vida"],
    ["yahya", "YAHYA"]
  ].map(([slug, name]) => [
    `accessory/rozpaliuvachi-dlia-vuhillia/${slug}`,
    name,
    `Розпалювачі ${name} для вугілля`,
    `Разжигатели ${name} для угля`
  ]),
  [
    "accessory/mundshtuki/mr-tip",
    "Mr. Tip",
    "Мундштуки Mr. Tip для кальяну",
    "Мундштуки Mr. Tip для кальяна"
  ],
  [
    "accessory/koshyky-dlia-vuhillia/mya",
    "MYA",
    "Кошики MYA для вугілля",
    "Корзины MYA для угля"
  ],
  [
    "accessory/shchitky-ta-ochyshchuvachi/hornet",
    "Hornet",
    "Щітки та очищувачі Hornet",
    "Щётки и очистители Hornet"
  ],
  ["bong/bonhy/boost", "BOOST", "Бонги бренду BOOST", "Бонги BOOST"],
  [
    "bong/bonhy/hookah-store",
    "Hookah Store",
    "Бонги без бренду",
    "Бонги без бренда"
  ],
  [
    "bong/shlify/420-series",
    "420 Series",
    "Шліфи та чаші 420 Series",
    "Шлифы и чаши 420 Series"
  ],
  [
    "pod/kartrydzhi/elf-bar",
    "Elf Bar",
    "Картриджі Elf Bar",
    "Картриджи Elf Bar"
  ]
];

test("typed headings keep the brand spelling and distinguish all subtypes and locales", async () => {
  const labels = [];
  for (const [path, name, uk, ru] of cases) {
    const [category, type, ...rest] = path.split("/");
    const slug = rest.pop();
    const [subtype] = rest;
    for (const [locale, expected] of Object.entries({ uk, ru })) {
      const written =
        category === "accessory" && !subtype
          ? messages[locale].Accessory.Types[type].Brands[slug]?.heading
          : undefined;
      const input = { locale, category, type, subtype, slug, name, written };
      const label = await brandListingHeading(input);
      assert.equal(label, expected, `${locale}/${path}`);
      assert.doesNotMatch(label, /Hookah Store|^(\S+) \1 /iu);
      assert.ok(!label.includes(slug), label);
      labels.push(label);
    }
  }
  assert.equal(new Set(labels).size, labels.length);
});

test("a type's brand phrase is written in both locales or in neither", () => {
  for (const category of ["Accessory", "Coal"]) {
    for (const [type, entry] of Object.entries(messages.uk[category].Types)) {
      const ru = messages.ru[category].Types[type];
      assert.equal(
        typeof entry?.brandListingTitle,
        typeof ru?.brandListingTitle,
        `${category}.${type}`
      );
    }
  }
});

test("an absent CMS name falls back to the slug", async () => {
  assert.equal(
    await brandListingHeading({
      locale: "uk",
      category: "pod",
      type: "kartrydzhi",
      name: "",
      slug: "elf-bar"
    }),
    "Картриджі elf-bar"
  );
});

test("a missing subtype title never falls back to the parent", async () => {
  await assert.rejects(
    brandListingHeading({
      locale: "uk",
      category: "accessory",
      type: "kolbi",
      subtype: "unknown",
      name: "YAHYA",
      slug: "yahya"
    }),
    /NEXT_NOT_FOUND/
  );
});
