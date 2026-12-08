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
  const module = createLoader({
    "@/lib/server": {
      cachedQuery: async (options) => {
        calls.push(options);
        return answer(options);
      }
    }
  })(resolve(src, "lib/categoryPrice.ts"));
  return { ...module, calls };
};

test("the price hook is the lowest in-stock price after discounts", async () => {
  const { getCategoryMinPrice, calls } = setUp(async () => ({
    data: {
      cheapest: { data: [priced(450)] },
      discounted: { data: [priced(500, "20"), priced(1000, 50)] }
    }
  }));
  assert.equal(await getCategoryMinPrice("tobacco"), 400);
  const { filters, discountedFilters } = calls[0].variables;
  assert.deepEqual(filters, {
    category: { name: { eq: "tobacco" } },
    numberOf: { gt: 0 },
    price: { gt: 0 }
  });
  assert.deepEqual(discountedFilters, { ...filters, discount: { gte: 1 } });
});

test("the hookah category quotes hookahs, not shafts", async () => {
  const { getCategoryMinPrice, calls } = setUp(async () => ({
    data: { cheapest: { data: [priced(3200)] }, discounted: { data: [] } }
  }));
  assert.equal(await getCategoryMinPrice("hookah"), 3200);
  const excluded = calls[0].variables.filters.not.or;
  assert.deepEqual(excluded.slice(0, 2), [
    { name: { startsWith: "Шахта" } },
    { name: { startsWith: "шахта" } }
  ]);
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
      assert.match(
        title,
        new RegExp(` ${word} 1250 грн[ ,].* \\| Hookah Store$`)
      );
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
