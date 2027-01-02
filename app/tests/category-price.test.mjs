import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { priceData, priceQuery } from "./support/category-prices.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const { createTranslator } = appRequire("next-intl");
const messages = (locale) =>
  JSON.parse(
    readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
  );

const catalogRead = createLoader({})(resolve(src, "lib/catalogRead.ts"));

const setUp = (answer) => {
  const calls = [];
  const fills = [];
  const confirmations = [];
  let marked = false;
  const helpers = createLoader({
    "@/lib/catalogRead": {
      ...catalogRead,
      confirmCatalogFill: async (signal) => {
        confirmations.push(signal);
        return true;
      },
      markCatalogDegraded: () => {
        marked = true;
      }
    },
    "@/lib/server": {
      cachedCatalog: async (key, load, settings) => {
        fills.push({ key, ...settings });
        return load(new AbortController().signal);
      },
      fetchCatalogData: async (query, variables, signal) => {
        const options = {
          query,
          variables,
          signal,
          pageTags: fills.at(-1).pageTags
        };
        calls.push(options);
        return answer(options, calls.length - 1);
      }
    }
  })(resolve(src, "lib/categoryPrice.ts"));
  return { ...helpers, calls, fills, confirmations, degraded: () => marked };
};

const catalog = (groups, changePage) => {
  const rows = groups.flatMap(([price, discount, count = 1, extra]) =>
    Array.from({ length: count }, () => ({
      price,
      discount,
      numberOf: 1,
      category: { name: "coal" },
      ...extra
    }))
  );
  rows.forEach((row, index) => {
    row.compositeId = String(index).padStart(5, "0");
  });
  return setUp(({ query, variables }, index) => {
    const data = priceQuery(rows, query, variables);
    changePage?.(data, index);
    return data;
  });
};

const checkRange = (scenario, [min, max, pages = 1], ...rows) => {
  test(`catalog prices: ${scenario}`, async () => {
    const { getCategoryPriceRange, calls, fills, confirmations, degraded } =
      catalog(rows);
    const range = await getCategoryPriceRange("coal");
    assert.deepEqual(range, min === null ? null : { min, max });
    assert.equal(degraded(), false);
    assert.equal(calls.length, pages);
    assert.equal(fills.length, 1);
    assert.deepEqual(confirmations, pages > 1 ? [calls[0].signal] : []);
    assert.equal(fills[0].storeWhen(range), min === null ? "known" : "store");
    for (const [index, call] of calls.entries()) {
      assert.equal(call.signal, calls[0].signal);
      assert.equal(call.variables.page, index + 1);
      assert.equal(
        call.query.definitions[0].name.value,
        index ? "GetCategoryDiscountedPrices" : "GetCategoryMinPrice"
      );
    }
  });
};

checkRange(
  "free, regular and discounted items",
  [80, 180],
  [50, 100],
  [80, null],
  [200, 10]
);
checkRange(
  "free item before two regular prices",
  [80, 180],
  [50, 100],
  [80, null],
  [120, 0],
  [200, 10]
);
checkRange("free item before a single price", [80, 80], [50, 100], [80, 0]);
checkRange("rounded zero", [80, 180], [1, 50], [80, 0], [200, 10]);
checkRange("fraction below one", [80, 180], [0.75, null], [80, 0], [200, 10]);
checkRange("only regular prices", [80, 200], [80, null], [200, 0]);
checkRange("all zero after discounts", [null, null], [50, 100], [1, 50]);
checkRange("mixed prices", [40, 180], [50, 20], [80, 0], [200, 10]);
checkRange("last sale is cheapest", [22, 180], [200, 10, 100], [220, 90]);
checkRange("first sale is priciest", [140, 180], [190, 5], [200, 30, 100]);
checkRange(
  "middle discount",
  [12, 127],
  [100, 10, 100],
  [120, 90],
  [150, 15, 100]
);
checkRange(
  "tied base prices",
  [10, 90],
  [100, 10, 100],
  [100, 90],
  [100, 10, 100]
);
checkRange("full page", [22, 180], [200, 10, 249], [220, 90], [91, 0]);
checkRange("short final page", [25, 170, 2], [200, 15, 250], [250, 90]);
checkRange(
  "middle tie across three pages",
  [20, 160, 3],
  [200, 20, 250],
  [200, 90],
  [200, 20, 250]
);
checkRange(
  "highest net price on the middle page",
  [80, 234, 3],
  [200, 60, 250],
  [260, 10],
  [270, 50, 250]
);

for (const [reason, corrupt] of Object.entries({
  "missing page": (data) => delete data.discounted,
  "missing count": ({ discounted }) => delete discounted.meta,
  "short page": ({ discounted }) => discounted.data.pop(),
  "missing price": ({ discounted }) =>
    delete discounted.data[0].attributes.price,
  "missing discount": ({ discounted }) =>
    delete discounted.data[0].attributes.discount,
  "changed total": ({ discounted }) => {
    discounted.meta.pagination.total++;
  },
  "wrong page": ({ discounted }) => {
    discounted.meta.pagination.page = 1;
  },
  "failed read": () => {
    throw new Error("Interrupted read");
  }
})) {
  test(`catalog prices: ${reason} during continuation hides both bounds`, async () => {
    const { getCategoryPriceRange, calls, degraded } = catalog(
      [
        [110, null],
        [200, 10, 250],
        [240, 90]
      ],
      (data, index) => {
        if (index === 1) corrupt(data);
      }
    );
    assert.equal(await getCategoryPriceRange("coal"), null);
    assert.equal(calls.length, 2);
    assert.equal(degraded(), true);
  });
}

test("catalog prices: empty, malformed and unbounded reads are distinct", async () => {
  for (const total of [0, null, -1, 1.5, 1_000_000]) {
    const { getCategoryPriceRange, calls, degraded } = catalog(
      [[80, null]],
      ({ discounted }) => {
        discounted.meta.pagination.total = total;
      }
    );
    const range = await getCategoryPriceRange("coal");
    assert.deepEqual(range, total === 0 ? { min: 80, max: 80 } : null);
    assert.equal(degraded(), total !== 0);
    assert.equal(calls.length, 1);
  }
});

test("catalog prices: brand, type, subtype and stock apply on every page", async () => {
  const scope = {
    category: { name: "accessory" },
    type: { slugType: "chasha" },
    subtype: { slug: "phunnel" },
    brand: { slug: "storm" }
  };
  const { getCategoryPriceRange, calls } = catalog([
    [100, 0, 1, scope],
    [200, 10, 250, scope],
    [250, 90, 1, scope],
    [10, 10, 1, { ...scope, category: { name: "coal" } }],
    [5, 0, 1, { ...scope, numberOf: 0 }],
    [8, 10, 1, { ...scope, brand: { slug: "other" } }],
    [400, 10, 1, { ...scope, type: { slugType: "other" } }],
    [500, 0, 1, { ...scope, subtype: { slug: "other" } }]
  ]);
  assert.deepEqual(
    await getCategoryPriceRange("accessory", "storm", "chasha", {
      subtype: "phunnel"
    }),
    { min: 25, max: 180 }
  );
  assert.equal(calls.length, 2);
  assert.deepEqual(
    calls[1].variables.discountedFilters,
    calls[0].variables.discountedFilters
  );
  assert.deepEqual(calls[0].pageTags, [
    "catalog:lists",
    "catalog:l:accessory:b:storm"
  ]);
});

test("catalog prices: shafts are included only when requested", async () => {
  const hookah = { category: { name: "hookah" }, name: "Кальян" };
  const { getCategoryPriceRange } = catalog([
    [100, 0, 1, hookah],
    [50, 0, 1, { ...hookah, name: "Шахта" }],
    [500, 10, 1, { ...hookah, name: "шахта" }]
  ]);
  assert.deepEqual(await getCategoryPriceRange("hookah"), {
    min: 100,
    max: 100
  });
  assert.deepEqual(
    await getCategoryPriceRange("hookah", undefined, undefined, {
      withShafts: true
    }),
    { min: 50, max: 450 }
  );
});

test("the price hook is the lowest in-stock price after discounts", async () => {
  const { getCategoryMinPrice, calls } = setUp(() =>
    priceData(450, 450, [
      [500, "20"],
      [1000, 50]
    ])
  );
  assert.equal(await getCategoryMinPrice("tobacco"), 400);
  const { discountedFilters, undiscountedFilters } = calls[0].variables;
  const filters = {
    category: { name: { eq: "tobacco" } },
    numberOf: { gt: 0 },
    price: { gte: 1 }
  };
  assert.deepEqual(discountedFilters, { ...filters, discount: { gte: 1 } });
  assert.deepEqual(undiscountedFilters, {
    ...filters,
    or: [{ discount: { null: true } }, { discount: { lt: 1 } }]
  });
});

test("the price range tops out at the highest in-stock price after discounts", async () => {
  const { getCategoryPriceRange } = setUp(() =>
    priceData(450, 9000, [
      [500, "20"],
      [20000, 50],
      [12000, "10"]
    ])
  );
  assert.deepEqual(await getCategoryPriceRange("hookah"), {
    min: 400,
    max: 10800
  });
});

test("the hookah category quotes hookahs, not shafts", async () => {
  const { getCategoryMinPrice, calls } = setUp(() => priceData(3200));
  assert.equal(await getCategoryMinPrice("hookah"), 3200);
  const { discountedFilters, undiscountedFilters } = calls[0].variables;
  for (const variables of [discountedFilters, undiscountedFilters]) {
    assert.deepEqual(variables.not.or.slice(0, 2), [
      { name: { startsWith: "Шахта" } },
      { name: { startsWith: "шахта" } }
    ]);
  }
});

test("a brand price reads the same in-stock hookahs narrowed to the brand", async () => {
  const { getCategoryMinPrice, calls } = setUp(() =>
    priceData(2900, 2900, [[3000, 10]])
  );
  assert.equal(await getCategoryMinPrice("hookah", "yahya"), 2700);
  await getCategoryMinPrice("hookah");
  const [brand, category] = calls.map(({ variables }) => variables);
  for (const key of ["discountedFilters", "undiscountedFilters"]) {
    assert.deepEqual(brand[key], {
      ...category[key],
      brand: { slug: { eq: "yahya" } }
    });
    assert.equal("brand" in category[key], false);
  }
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
  const empty = catalog([[0, 0]]);
  assert.equal(await empty.getCategoryMinPrice("coal"), null);
  assert.equal(empty.degraded(), false);
  const failing = setUp(async () => {
    throw new Error("strapi down");
  });
  assert.equal(await failing.getCategoryMinPrice("coal"), null);
});

test("invalid or zero prices after a discount do not set listing prices", async () => {
  const { getCategoryPriceRange } = catalog([
    [1, 50],
    [100, 100],
    [50, 110],
    [125, 20],
    [300, 100]
  ]);
  assert.deepEqual(await getCategoryPriceRange("coal"), { min: 100, max: 100 });
});

test("an unknown regular maximum leaves a confirmed minimum without a range", async () => {
  const { getCategoryPriceRange, degraded, fills } = setUp(() =>
    priceData(80, null, [[200, 10]])
  );
  const range = await getCategoryPriceRange("pod");
  assert.deepEqual(range, { min: 80, max: null });
  assert.equal(fills[0].storeWhen(range), "skip");
  assert.equal(degraded(), true);
});

test("a long coal price keeps the delivery title and the exact price in the description", async () => {
  const { categoryMetadataText } = setUp(() => priceData(99999));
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
      new Promise((resolve) => setTimeout(() => resolve(priceData(300)), 2500))
  );
  assert.equal(await slow.getCategoryMinPrice("coal"), 300);
});

for (const [locale, word] of [
  ["uk", "від"],
  ["ru", "от"]
]) {
  test(`${locale} category titles and descriptions carry the price`, async () => {
    const { categoryMetadataText } = setUp(() => priceData(1250));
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
  const { categoryMetadataText } = setUp(() => data);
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

for (const [locale, from, to, delivery] of [
  ["uk", "від", "до", "Новою поштою"],
  ["ru", "от", "до", "Новой почтой"]
]) {
  test(`${locale} hookah description quotes the price range`, async () => {
    const { t, text } = await hookahText(locale, priceData(3200, 48500));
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
      const { text } = await hookahText(locale, priceData(min, max));
      assert.ok(
        text.description.length <= 160,
        `${text.description.length}: ${text.description}`
      );
    }
  });

  test(`${locale} hookah description falls back to the lowest price alone`, async () => {
    const noMax = await hookahText(locale, priceData(3200, null));
    const sameMax = await hookahText(locale, priceData(3200, 3200.5));
    const missingRead = await hookahText(locale, {
      ...priceData(3200),
      priciest: undefined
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
  const { categoryMetadataText } = setUp(() => priceData(250, 5000));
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
  const { categoryMetadataText, calls } = setUp(() => priceData(1450));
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
  const { discountedFilters, undiscountedFilters } = calls[0].variables;
  for (const variables of [discountedFilters, undiscountedFilters]) {
    assert.deepEqual(variables.type, { slugType: { eq: "bonhy" } });
    assert.deepEqual(variables.category, { name: { eq: "bong" } });
  }
});
