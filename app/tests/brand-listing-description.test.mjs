import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const { createTranslator } = appRequire("next-intl");
const messages = {
  uk: appRequire("./messages/uk.json"),
  ru: appRequire("./messages/ru.json")
};
const intl = {
  getMessages: async ({ locale }) => messages[locale],
  getTranslations: async ({ locale, namespace }) =>
    createTranslator({
      locale,
      namespace,
      messages: messages[locale],
      onError(error) {
        throw error;
      }
    })
};
const { brandListingDescription } = createLoader({ "next-intl/server": intl })(
  resolve(src, "lib/brandListingDescription.ts")
);
const listing = (total, ...names) => ({
  pagination: { total },
  products: names.map((name) => ({
    attributes: { name, numberOf: 0, price: 135 }
  }))
});
const lengthOf = (text) => [...text.trim().replace(/\s+/g, " ")].length;

for (const locale of ["uk", "ru"]) {
  const uk = locale === "uk";
  const heading = uk ? "Чаші Storm для кальяну" : "Чаши Storm для кальяна";
  const age = uk
    ? "Продаж лише особам від 18 років."
    : "Продажа только лицам от 18 лет.";
  const describe = async (list, options = {}) => {
    const text = await brandListingDescription({
      locale,
      category: "accessory",
      heading,
      page: 1,
      list,
      ...options
    });
    assert.ok(lengthOf(text) >= 90, text);
    assert.doesNotMatch(text, /грн|₴|в наявності|в наличии|135/iu);
    return text;
  };
  test(`${locale} counts all positions independently of the visible rows and stock`, async () => {
    const units = uk
      ? ["позиція", "позиції", "позицій"]
      : ["позиция", "позиции", "позиций"];
    for (const [total, form] of [
      [1, 0],
      [2, 1],
      [5, 2],
      [11, 2],
      [12, 2],
      [13, 2],
      [14, 2],
      [21, 0],
      [25, 2],
      [80, 2],
      [101, 0]
    ]) {
      const text = await describe(listing(total, "Storm Bolt"));
      assert.ok(text.includes(`${total} ${units[form]}.`), text);
      assert.ok(text.includes("«Storm Bolt»"), text);
      assert.ok(lengthOf(text) <= 160, text);
    }
  });
  test(`${locale} uses the first nonblank name whole or falls back to delivery`, async () => {
    assert.match(
      await describe(listing(2, "  ", " Storm    Bolt ")),
      /«Storm Bolt»/
    );
    for (const name of [undefined, " ", "Long ".repeat(65)]) {
      const text = await describe(listing(1, name));
      assert.doesNotMatch(text, /Long|undefined|«»/);
      assert.match(text, uk ? /Новою поштою/ : /Новой почтой/);
    }
    const long = heading.repeat(9);
    assert.ok((await describe(listing(1), { heading: long })).startsWith(long));
  });
  test(`${locale} measures normalized written copy in Unicode code points`, async () => {
    const short = "🌿".repeat(87) + "   X";
    assert.notEqual(await describe(listing(1), { written: short }), short);
    const exact = short + "!";
    assert.equal(await describe(listing(1), { written: exact }), exact);
  });
  test(`${locale} distinguishes empty and unreadable listings and retains age limits`, async () => {
    for (const category of ["pod", "bong"]) {
      for (const list of [
        null,
        listing(-1),
        listing(1.5),
        listing("0"),
        listing(0),
        listing(5, "Special")
      ]) {
        const text = await describe(list, {
          category,
          heading:
            category === "pod"
              ? uk
                ? "Под-системи Elf Bar"
                : "Под-системы Elf Bar"
              : "Бонги Storm"
        });
        assert.ok(text.endsWith(age), text);
        if (list?.pagination.total === 0)
          assert.match(text, /немає товарів|нет товаров/);
        else if (list?.pagination.total !== 5)
          assert.match(text, /не вдалося|не удалось/);
        if (category === "pod")
          assert.doesNotMatch(
            text,
            /Special|купи|знижк|скидк|стил|здоров|безпеч|безопас/iu
          );
      }
    }
  });
  test(`${locale} preserves written clay copy only on page one and skips fixed prices`, async () => {
    const written =
      messages[locale].Accessory.Types.chasha.Subtypes.hlyniani.Brands.storm
        .Metadata.description;
    assert.equal(await describe(listing(2), { written }), written);
    const later = await describe(listing(80), { page: 99, written });
    const suffix = uk ? "— стор. 99" : "— стр. 99";
    assert.ok(later.startsWith(`${heading} ${suffix}.`));
    assert.equal(later.split(suffix).length, 2);
    const kaloud =
      messages[locale].Accessory.Types.kalaudi.Brands.kaloud.Metadata
        .description;
    assert.match(await describe(listing(2), { written: kaloud }), /2 пози/);
  });
}

test("short Russian Moze copy is replaced", async () => {
  const written = messages.ru.Hookah.Brands.moze.Metadata.description;
  const text = await brandListingDescription({
    locale: "ru",
    category: "hookah",
    heading: "Кальяны Moze",
    written,
    list: listing(9),
    page: 1
  });
  assert.notEqual(text, written);
  assert.match(text, /9 позиций/);
  assert.ok(lengthOf(text) >= 90);
});
