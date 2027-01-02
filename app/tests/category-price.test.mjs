import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const { createTranslator } = appRequire("next-intl");
const messages = (locale) =>
  JSON.parse(
    readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
  );

const priced = (price, discount = 0) => ({ attributes: { price, discount } });

const setUp = (answer) => {
  const calls = [];
  const helpers = createLoader({
    "@/lib/server": {
      cachedQuery: async (options) => {
        calls.push(options);
        return answer(options);
      }
    }
  })(resolve(src, "lib/categoryPrice.ts"));
  return { ...helpers, calls };
};

test("the price hook is the lowest in-stock price after discounts", async () => {
  const { getCategoryMinPrice, calls } = setUp(async () => ({
    data: {
      cheapest: { data: [priced(450)] },
      discounted: { data: [priced(500, "20"), priced(1000, 50)] }
    }
  }));
  assert.equal(await getCategoryMinPrice("tobacco"), 400);
  const { filters, discountedFilters, undiscountedFilters } =
    calls[0].variables;
  assert.deepEqual(filters, {
    category: { name: { eq: "tobacco" } },
    numberOf: { gt: 0 },
    price: { gt: 0 }
  });
  assert.deepEqual(discountedFilters, { ...filters, discount: { gte: 1 } });
  assert.deepEqual(undiscountedFilters, {
    ...filters,
    or: [{ discount: { null: true } }, { discount: { lt: 1 } }]
  });
});

test("the price range tops out at the highest in-stock price after discounts", async () => {
  const { getCategoryPriceRange } = setUp(async () => ({
    data: {
      cheapest: { data: [priced(450)] },
      discounted: { data: [priced(500, "20")] },
      priciest: { data: [priced(9000)] },
      priciestDiscounted: { data: [priced(20000, 50), priced(12000, "10")] }
    }
  }));
  assert.deepEqual(await getCategoryPriceRange("hookah"), {
    min: 400,
    max: 10800
  });
});

test("the hookah category quotes hookahs, not shafts", async () => {
  const { getCategoryMinPrice, calls } = setUp(async () => ({
    data: { cheapest: { data: [priced(3200)] }, discounted: { data: [] } }
  }));
  assert.equal(await getCategoryMinPrice("hookah"), 3200);
  const { filters, discountedFilters, undiscountedFilters } =
    calls[0].variables;
  for (const variables of [filters, discountedFilters, undiscountedFilters]) {
    assert.deepEqual(variables.not.or.slice(0, 2), [
      { name: { startsWith: "Шахта" } },
      { name: { startsWith: "шахта" } }
    ]);
  }
});

test("a brand price reads the same in-stock hookahs narrowed to the brand", async () => {
  const { getCategoryMinPrice, calls } = setUp(async () => ({
    data: {
      cheapest: { data: [priced(2900)] },
      discounted: { data: [priced(3000, 10)] }
    }
  }));
  assert.equal(await getCategoryMinPrice("hookah", "yahya"), 2700);
  await getCategoryMinPrice("hookah");
  const [brand, category] = calls.map(({ variables }) => variables);
  assert.deepEqual(brand.filters, {
    ...category.filters,
    brand: { slug: { eq: "yahya" } }
  });
  assert.deepEqual(brand.discountedFilters, {
    ...brand.filters,
    discount: { gte: 1 }
  });
  assert.equal("brand" in category.filters, false);
  assert.deepEqual(
    calls.map(({ pageTags }) => pageTags),
    [
      ["catalog:lists", "catalog:l:hookah:b:yahya"],
      ["catalog:lists", "catalog:l:hookah"]
    ]
  );
  assert.equal(calls[0].query, calls[1].query);
});

test("no data or a failure gives no price", async () => {
  const empty = setUp(async () => ({
    data: { cheapest: { data: [] }, discounted: { data: [priced(0)] } }
  }));
  assert.equal(await empty.getCategoryMinPrice("coal"), null);
  const failing = setUp(async () => {
    throw new Error("strapi down");
  });
  assert.equal(await failing.getCategoryMinPrice("coal"), null);
});

test("invalid or zero prices after a discount do not set listing prices", async () => {
  const { getCategoryPriceRange } = setUp(async () => ({
    data: {
      cheapest: { data: [priced(1, 50)] },
      discounted: {
        data: [priced(100, 100), priced(50, 110), priced(125, 20)]
      },
      priciestDiscounted: { data: [priced(300, 100)] }
    }
  }));
  assert.deepEqual(await getCategoryPriceRange("pod"), { min: 100, max: null });
});

test("a long coal price keeps the delivery title and the exact price in the description", async () => {
  const { categoryMetadataText } = setUp(async () => ({
    data: { cheapest: { data: [priced(99999)] } }
  }));
  const t = createTranslator({
    locale: "uk",
    messages: messages("uk"),
    namespace: "Coal.Metadata"
  });
  const { title, description } = await categoryMetadataText("coal", t);
  assert.equal(title, t("title"));
  assert.equal(description, t("descriptionWithPrice", { price: "99999" }));
});

test("a slow answer still yields the price instead of being abandoned", async () => {
  const slow = setUp(
    () =>
      new Promise((resolve) =>
        setTimeout(
          () =>
            resolve({
              data: {
                cheapest: { data: [priced(300)] },
                discounted: { data: [] }
              }
            }),
          2500
        )
      )
  );
  assert.equal(await slow.getCategoryMinPrice("coal"), 300);
});

for (const [locale, word] of [
  ["uk", "від"],
  ["ru", "от"]
]) {
  test(`${locale} category titles and descriptions carry the price`, async () => {
    const { categoryMetadataText } = setUp(async () => ({
      data: { cheapest: { data: [priced(1250)] }, discounted: { data: [] } }
    }));
    for (const namespace of ["Hookah", "Tobacco", "Coal", "Accessory"]) {
      const t = createTranslator({
        locale,
        messages: messages(locale),
        namespace: `${namespace}.Metadata`
      });
      const { title, description } = await categoryMetadataText(
        namespace.toLowerCase(),
        t
      );
      // Kyiv delivery titles drop the site name to stay within 65 characters.
      assert.match(
        title,
        namespace === "Accessory"
          ? new RegExp(` ${word} 1250 грн[ ,].* \\| Hookah Store$`)
          : new RegExp(` ${word} 1250 грн$`)
      );
      assert.ok(title.length <= 65, title);
      assert.match(description, new RegExp(` ${word} 1250 грн[ .]`));
    }
  });
}

test("without a price the original texts stay", async () => {
  const { categoryMetadataText } = setUp(async () => {
    throw new Error("strapi down");
  });
  const t = createTranslator({
    locale: "uk",
    messages: messages("uk"),
    namespace: "Hookah.Metadata"
  });
  assert.deepEqual(await categoryMetadataText("hookah", t), {
    title: t("title"),
    description: t("description")
  });
});

const hookahText = async (locale, data) => {
  const { categoryMetadataText } = setUp(async () => ({ data }));
  const t = createTranslator({
    locale,
    messages: messages(locale),
    namespace: "Hookah.Metadata"
  });
  return {
    t,
    text: await categoryMetadataText("hookah", t, { withRange: true })
  };
};

const rangeData = (min, max) => ({
  cheapest: { data: [priced(min)] },
  discounted: { data: [] },
  priciest: { data: [priced(max)] },
  priciestDiscounted: { data: [] }
});

for (const [locale, from, to, delivery] of [
  ["uk", "від", "до", "Новою поштою"],
  ["ru", "от", "до", "Новой почтой"]
]) {
  test(`${locale} hookah description quotes the price range`, async () => {
    const { t, text } = await hookahText(locale, rangeData(3200, 48500));
    assert.equal(text.title, t("titleWithPrice", { price: "3200" }));
    assert.match(text.title, new RegExp(` ${from} 3200 грн$`));
    assert.match(
      text.description,
      new RegExp(` ${from} 3200 ${to} 48500 грн `)
    );
    assert.ok(text.description.includes(delivery));
    for (const brand of ["Hornet", "YAHYA", "Karma", "AROMA", "GRAMM"]) {
      assert.ok(text.description.includes(brand), brand);
    }
  });

  test(`${locale} hookah description stays within 160 characters`, async () => {
    for (const [min, max] of [
      [100, 999999],
      [99999, 999999],
      [999998, 999999]
    ]) {
      const { text } = await hookahText(locale, rangeData(min, max));
      assert.ok(
        text.description.length <= 160,
        `${text.description.length}: ${text.description}`
      );
    }
  });

  test(`${locale} hookah description falls back to the lowest price alone`, async () => {
    const noMax = await hookahText(locale, {
      cheapest: { data: [priced(3200)] },
      discounted: { data: [] },
      priciest: { data: [] },
      priciestDiscounted: { data: [] }
    });
    const sameMax = await hookahText(locale, rangeData(3200, 3200.5));
    const missingRead = await hookahText(locale, {
      cheapest: { data: [priced(3200)] },
      discounted: { data: [] }
    });
    for (const { t, text } of [noMax, sameMax, missingRead]) {
      assert.deepEqual(text, {
        title: t("titleWithPrice", { price: "3200" }),
        description: t("descriptionWithPrice", { price: "3200" })
      });
    }
  });
}

test("other categories keep the lowest-price description", async () => {
  const { categoryMetadataText } = setUp(async () => ({
    data: rangeData(250, 5000)
  }));
  for (const locale of ["uk", "ru"]) {
    for (const namespace of ["Tobacco", "Coal", "Accessory", "Bong"]) {
      const t = createTranslator({
        locale,
        messages: messages(locale),
        namespace: `${namespace}.Metadata`
      });
      assert.deepEqual(
        await categoryMetadataText(namespace.toLowerCase(), t),
        {
          title: t("titleWithPrice", { price: "250" }),
          description: t("descriptionWithPrice", { price: "250" })
        },
        `${locale} ${namespace}`
      );
    }
  }
});

test("the hookah page asks for the price range", () => {
  const page = readFileSync(
    resolve(src, "app/[locale]/hookah/page.tsx"),
    "utf8"
  );
  assert.match(
    page,
    /categoryMetadataText\(Category\.HOOKAH, t, \{ withRange: true \}\)/
  );
});

test("a type price reads only the in-stock products of that type", async () => {
  const { categoryMetadataText, calls } = setUp(async () => ({
    data: { cheapest: { data: [priced(1450)] }, discounted: { data: [] } }
  }));
  const t = createTranslator({
    locale: "uk",
    messages: messages("uk"),
    namespace: "Bong.Types.bonhy.Metadata"
  });
  const text = await categoryMetadataText("bong", t, { type: "bonhy" });
  assert.deepEqual(text, {
    title: t("titleWithPrice", { price: "1450" }),
    description: t("descriptionWithPrice", { price: "1450" })
  });
  const { filters, discountedFilters, undiscountedFilters } =
    calls[0].variables;
  for (const variables of [filters, discountedFilters, undiscountedFilters])
    assert.deepEqual(variables.type, { slugType: { eq: "bonhy" } });
  assert.deepEqual(filters.category, { name: { eq: "bong" } });
});
