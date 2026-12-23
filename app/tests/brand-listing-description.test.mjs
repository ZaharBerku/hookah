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
      type: "chasha",
      slug: "storm",
      name: "Storm",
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
      [3, 1],
      [4, 1],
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
      const count =
        total === 1 ? `одна ${units[form]}:` : `${total} ${units[form]},`;
      assert.ok(text.includes(count), text);
      assert.ok(text.includes("«Storm Bolt»"), text);
      assert.ok(lengthOf(text) <= 160, text);
    }
  });
  test(`${locale} keeps long names whole when only the selection fits`, async () => {
    const product =
      "Storm Hookah Limited Edition Matt Black Silver Collection 2026 Special Edition";
    assert.equal(
      await describe(listing(1, product)),
      uk
        ? `${heading}. У цьому розділі одна позиція: «${product}».`
        : `${heading}. В этом разделе одна позиция: «${product}».`
    );
    assert.equal(
      await describe(listing(6, product)),
      uk
        ? `${heading}. У цьому розділі Hookah Store 6 позицій, зокрема «${product}».`
        : `${heading}. В этом разделе Hookah Store 6 позиций, в том числе «${product}».`
    );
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
  test(`${locale} ignores a long other branch interpolating its name selector`, async () => {
    const name = "Example".repeat(15);
    const text = await describe(listing(6), {
      type: "koshyky-dlia-vuhillia",
      slug: "example",
      name,
      heading: uk ? "Кошики для вугілля" : "Корзины для угля"
    });
    assert.match(text, /6 пози/);
    assert.ok(!text.includes(name));
  });
  test(`${locale} keeps a feminine product name in the nominative in both subtype forms`, async () => {
    const options = {
      subtype: "hlyniani",
      name: "Gorilla",
      slug: "gorilla",
      heading: uk
        ? "Глиняні чаші Gorilla для кальяну"
        : "Глиняные чаши Gorilla для кальяна"
    };
    const product = uk
      ? "Чаша для кальяну Gorilla Phunell"
      : "Чаша для кальяна Gorilla Phunell";
    assert.equal(
      await describe(listing(1, product), options),
      uk
        ? "Глиняні чаші Gorilla для кальяну. У розділі одна позиція: «Чаша для кальяну Gorilla Phunell». Відправляємо з Києва Новою поштою по всій Україні."
        : "Глиняные чаши Gorilla для кальяна. В разделе одна позиция: «Чаша для кальяна Gorilla Phunell». Отправляем заказы из Киева Новой почтой по всей Украине."
    );
    assert.equal(
      await describe(listing(6, product), options),
      uk
        ? "Глиняні чаші Gorilla для кальяну. У розділі 6 позицій, зокрема «Чаша для кальяну Gorilla Phunell». Відправляємо з Києва Новою поштою по всій Україні."
        : "Глиняные чаши Gorilla для кальяна. В разделе 6 позиций, среди них «Чаша для кальяна Gorilla Phunell». Отправляем заказы из Киева Новой почтой по всей Украине."
    );
  });
  test(`${locale} uses inner quotation marks within product names`, async () => {
    assert.match(
      await describe(listing(1, "Storm «Bolt» Black")),
      /«Storm „Bolt“ Black»/
    );
  });
  test(`${locale} falls back to an example for unknown restricted types`, async () => {
    for (const category of ["bong", "pod"]) {
      const text = await describe(listing(2, "Model Blue"), {
        category,
        type: "new-type",
        heading: "Storm"
      });
      assert.ok(
        text.includes(
          uk
            ? "У розділі 2 позиції, зокрема «Model Blue»."
            : "В разделе 2 позиции, среди них «Model Blue»."
        )
      );
      assert.doesNotMatch(text, /BrandListing|new-type/);
      assert.ok(text.endsWith(age));
    }
  });
  test(`${locale} shows examples instead of unverified card details`, async () => {
    for (const [category, type] of [
      ["pod", "kartrydzhi"],
      ["bong", "hryndery"],
      ["bong", "trubky"],
      ["bong", "sitky"],
      ["bong", "papir-ta-konusy"],
      ["bong", "vaporaizery"]
    ]) {
      const text = await describe(listing(1, "Model Black"), {
        category,
        type,
        heading: "Storm"
      });
      assert.ok(
        text.includes(
          uk
            ? "У розділі одна позиція: «Model Black»."
            : "В разделе одна позиция: «Model Black»."
        ),
        text
      );
      assert.ok(text.endsWith(age));
    }
  });
  test(`${locale} keeps a long restricted example and the age notice without delivery`, async () => {
    const product = uk
      ? "Папір для самокруток Juicy Jay's Strawberry Kiwi King Size Slim, 32 аркуші"
      : "Бумага для самокруток Juicy Jay's Strawberry Kiwi King Size Slim, 32 листа";
    const text = await describe(listing(8, product), {
      category: "bong",
      type: "papir-ta-konusy",
      name: "Juicy Jays",
      heading: uk ? "Папір і конуси Juicy Jays" : "Бумага и конусы Juicy Jays"
    });
    assert.ok(text.includes(`«${product}»`), text);
    assert.ok(text.endsWith(age));
    assert.ok(lengthOf(text) <= 160, text);
    assert.doesNotMatch(text, /Доставка/);
  });
  test(`${locale} identifies joint diameter in the model name`, async () => {
    const text = await describe(listing(7), {
      category: "bong",
      type: "shlify",
      name: "Amsterdam",
      heading: uk ? "Шліфи та чаші Amsterdam" : "Шлифы и чаши Amsterdam"
    });
    assert.match(
      text,
      uk
        ? /Діаметр шліфа вказано в назві моделі Amsterdam/
        : /Диаметр шлифа указан в названии модели Amsterdam/
    );
    assert.doesNotMatch(text, /тип з’єднання|тип соединения/);
    assert.ok(text.endsWith(age));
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
          name: category === "pod" ? "Elf Bar" : "Storm",
          type: category === "pod" ? "pod-systemy" : "bonhy",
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
          assert.match(text, /Ціну й наявність|Цена и наличие/);
        else if (category === "bong")
          assert.match(text, /матеріал і висоту|материал и высота/);
        else {
          assert.match(
            text,
            uk
              ? /У картці товару — ємність акумулятора, потужність і підтримуваний опір випарника/
              : /В карточке товара — емкость аккумулятора, мощность и сопротивление испарителя/
          );
          assert.ok(lengthOf(text) <= 160, text);
        }
        if (category === "pod")
          assert.doesNotMatch(
            text,
            /Special|купи|знижк|скидк|стил|здоров|безпеч|безопас/iu
          );
      }
    }
  });
  const empty = uk
    ? "У цьому розділі Hookah Store зараз немає товарів. Інші бренди можна переглянути в каталозі."
    : "В этом разделе Hookah Store сейчас нет товаров. Другие марки представлены в каталоге магазина.";
  for (const [source, options, expected] of [
    [
      "direct",
      {
        category: "hookah",
        heading: uk
          ? "Шахти та кальяни Karma (Карма)"
          : "Шахты и кальяны Karma (Карма)",
        written: messages[locale].Hookah.Brands.karma.Metadata.description
      },
      uk
        ? "Шахти та кальяни Karma (Карма) з анодованого алюмінію й нержавіючої сталі: компактні 0.1 і 1.1, лінійка 3.0 з версією Mini та шахти 3.1–3.3."
        : "Шахты и кальяны Karma (Карма) из анодированного алюминия и нержавеющей стали: компактные 0.1 и 1.1, линейка 3.0 с версией Mini и шахты 3.1–3.3."
    ],
    [
      "ICU-selected",
      {
        type: "shlangi",
        heading: uk ? "Шланги Storm для кальяну" : "Шланги Storm для кальяна"
      },
      uk
        ? "Силіконові шланги Storm Soft Touch для кальяну: V2 Lux 11/17, V3 11/16, зелений 12/17 і люмінесцентний, а також набір із мундштуком і пружиною."
        : "Силиконовые шланги Storm Soft Touch для кальяна: V2 Lux 11/17, V3 11/16, зеленый 12/17 и люминесцентный, а также набор с мундштуком и пружиной."
    ]
  ]) {
    test(`${locale} replaces ${source} copy only for a confirmed empty listing`, async () => {
      for (const list of [
        listing(1),
        null,
        undefined,
        listing("0"),
        listing(-1)
      ]) {
        assert.equal(await describe(list, options), expected);
      }
      assert.equal(
        await describe(listing(0), options),
        `${options.heading}. ${empty}`
      );
    });
  }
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
    for (const price of [
      "135 грн",
      "135 ₴",
      "₴135",
      "135 гривень",
      "135 гривен"
    ]) {
      assert.match(
        await describe(listing(2), { written: written + " " + price }),
        /2 пози/
      );
    }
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
