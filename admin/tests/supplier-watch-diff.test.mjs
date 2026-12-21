import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, test } from "node:test";

const require = createRequire(import.meta.url);
const { RESTOCK_QUANTITY, diffProduct, rankLinks } = require("../src/supplier-watch/diff.js");
const { classifyLink, freshnessWindowMs, otherSupplierStaleReason } = require("../src/supplier-watch/freshness.js");
const { planChanges, valveExemptProducts } = require("../src/supplier-watch/apply.js");
const { ADAPTER_NAMES, adapterHasOptions, getAdapter } = require("../src/supplier-watch/adapters/index.js");

const supplierItem = (fields = {}) => ({
  id: 1,
  documentId: "item-1",
  name: "Wing",
  url: "https://supplier.test/1/",
  price: 1500,
  inStock: true,
  options: [],
  state: "linked",
  ...fields,
});
const row = (fields = {}) => ({ price: 1500, numberOf: 10, ...fields });
const link = (item, option = null, fields = {}) => ({ item, option, supplier: null, fresh: true, own: true, staleReason: null, ...fields });
const brief = ({ productDocumentId, supplierItemDocumentId, field, from, to, reason, option }) => ({
  productDocumentId,
  supplierItemDocumentId,
  field,
  from,
  to,
  reason,
  option,
});
const change = (fields) => ({ productDocumentId: "product-1", supplierItemDocumentId: "item-1", option: null, ...fields });
const diffOne = (item, rows, option = null) => diffProduct({ documentId: "product-1", rows }, [link(item, option)]);
const changesOf = (item, rows, option) => diffOne(item, rows, option).changes.map(brief);
const COLOURS = [
  { name: "Червоний", id: "8081" },
  { name: "Чорний", id: "8032" },
];

describe("fixed prices with a minimum margin", () => {
  const costChangedAt = "2026-12-12T03:00:00.000Z";
  const fixed = ({ fixedPrice = 450, price = 440, cost = 384, discount = 0, stale = false } = {}) => {
    const priceRule = { kind: "fixed", fixedPrice };
    const item = supplierItem({ price: 600, costPrice: cost, costChangedAt, lastChangeAt: "2026-12-13T03:00:00.000Z" });
    const links = [link(item)];
    if (stale) {
      links.push(link(supplierItem({ id: 2, documentId: "item-2" }), null, {
        supplier: { id: 2, priority: 0 }, fresh: false, own: false, staleReason: "full-run-too-old",
      }));
    }
    return diffProduct({ documentId: "product-1", rows: [row({ price, purchasePrice: cost, discount })], priceRule }, links, { minMargin: 20 });
  };

  test("raises a fixed target to the floor even with a stale better-ranked supplier", () => {
    const { changes: [raised, ...rest], warnings } = fixed({ discount: 20, stale: true });
    assert.deepEqual(brief(raised), change({ field: "price", from: 440, to: 600, reason: "min-margin" }));
    assert.deepEqual(
      [raised.targetPrice, raised.supplierPrice, raised.priceRule.fixedPrice, raised.cost, raised.minMarginPercent, raised.marginPercent, raised.sourceChangedAt],
      [450, 600, 450, 384, 20, 20, null]
    );
    assert.deepEqual(rest, []);
    assert.deepEqual(warnings, []);
    assert.equal(fixed().changes[0].sourceChangedAt, costChangedAt);
    assert.deepEqual(fixed({ price: 480 }), { changes: [], warnings: [] });
  });

  test("uses the fixed target at or above the floor or when no cost is known", () => {
    for (const options of [{ fixedPrice: 480 }, { fixedPrice: 500 }, { fixedPrice: 565, cost: 450 }, { fixedPrice: 450, cost: null }]) {
      const { changes, warnings } = fixed(options);
      assert.deepEqual(changes.map(brief), [change({ field: "price", from: 440, to: options.fixedPrice, reason: "price-rule" })]);
      assert.deepEqual(warnings, []);
    }
  });

  test("keeps the current price when no valid price can meet the floor", () => {
    for (const fields of [{ discount: 100 }, { cost: 90_000_000 }]) {
      const { changes, warnings } = fixed(fields);
      assert.deepEqual(changes, []);
      assert.deepEqual(warnings.map(({ code }) => code), ["min-margin-unreachable"]);
    }
  });

  test("uses the stored purchase price while a better-ranked stale supplier holds back the observed cost", () => {
    const primary = link(supplierItem(), null, {
      supplier: { id: 1, priority: 0 }, fresh: false, own: false, staleReason: "full-run-too-old",
    });
    const supplier = { id: 2, documentId: "secondary", name: "Secondary", priority: 1, hasDealerCosts: true };
    const secondary = link(supplierItem({ id: 2, documentId: "item-2", externalId: "2", price: 540 }), null, { supplier });
    const confirmedCosts = new Map([["item-2", { externalId: "2", price: 378, changedAt: costChangedAt }]]);
    const product = { documentId: "product-1", rows: [row({ price: 570, purchasePrice: 450 })], priceRule: { kind: "fixed", fixedPrice: 540 } };
    assert.deepEqual(diffProduct(product, [primary, secondary], { minMargin: 20, confirmedCosts }), { changes: [], warnings: [] });

    product.rows = [row({ price: 540, purchasePrice: 450 })];
    const { changes: [raised, ...rest], warnings } = diffProduct(product, [primary, secondary], { minMargin: 20, confirmedCosts });
    assert.deepEqual([raised.field, raised.to, raised.cost, raised.sourceChangedAt], ["price", 570, 450, null]);
    assert.deepEqual(raised.sources, []);
    assert.equal(valveExemptProducts([raised], {
      supplier: { ...supplier, lastFullRunStatus: "ok", lastFullRunAt: costChangedAt },
      minMarginChangedAt: "2026-12-13T03:00:00.000Z",
    }).size, 0);
    assert.deepEqual(rest, []);
    assert.deepEqual(warnings, []);
  });

  test("uses and stores a confirmed dealer cost when a fixed rule's supplier has no retail price", () => {
    const product = { documentId: "product-1", rows: [row({ price: 540, purchasePrice: 378 })], priceRule: { kind: "fixed", fixedPrice: 540 } };
    const supplier = { id: 1, priority: 0, hasDealerCosts: true };
    const item = supplierItem({ externalId: "1", price: null });
    const confirmedCosts = new Map([[item.documentId, { externalId: "1", price: 450, changedAt: costChangedAt }]]);
    const { changes, warnings } = diffProduct(product, [link(item, null, { supplier })], { minMargin: 20, confirmedCosts });
    assert.deepEqual(changes.map(({ field, from, to, reason }) => [field, from, to, reason]), [
      ["price", 540, 570, "min-margin"],
      ["purchasePrice", 378, 450, "supplier-cost"],
    ]);
    assert.deepEqual([changes[0].supplierPrice, changes[0].cost, changes[0].sourceChangedAt], [null, 450, costChangedAt]);
    assert.deepEqual(warnings, []);
  });
});

describe("brands whose purchase price the watch keeps", () => {
  const supplier = { id: 1, priority: 0, hasDealerCosts: true };
  const item = supplierItem({ externalId: "1", name: "Swipe Pineapple 50g", brand: "Swipe", price: 120 });
  const confirmedCosts = new Map([[item.documentId, { externalId: "1", price: 63, changedAt: "2026-12-21T01:00:00.000Z" }]]);
  const product = { documentId: "product-1", rows: [row({ price: 120, purchasePrice: 70 })] };

  test("leaves the purchase price of a kept brand and floors the price on it", () => {
    const { changes, warnings } = diffProduct(product, [link(item, null, { supplier })], { minMargin: 50, confirmedCosts, keepCostBrands: ["swipe"] });
    assert.deepEqual(changes.map(({ field, from, to, reason, cost }) => [field, from, to, reason, cost]), [["price", 120, 140, "min-margin", 70]]);
    assert.deepEqual(warnings, []);
  });

  test("still writes the dealer cost of other brands", () => {
    const { changes } = diffProduct(product, [link(item, null, { supplier })], { confirmedCosts, keepCostBrands: ["Tangiers"] });
    assert.deepEqual(changes.map(({ field, from, to }) => [field, from, to]), [["purchasePrice", 70, 63]]);
  });
});

describe("diffProduct with one link", () => {
  const cases = [
    { title: "nothing differs", item: supplierItem(), rows: [row()], expected: [] },
    {
      title: "the supplier price changed",
      item: supplierItem({ price: 1650 }),
      rows: [row()],
      expected: [change({ field: "price", from: 1500, to: 1650, reason: "price-changed" })],
    },
    { title: "decimal prices read as strings compare by value", item: supplierItem({ price: "1500.00" }), rows: [row({ price: "1500" })], expected: [] },
    {
      title: "our product has no price yet",
      item: supplierItem(),
      rows: [row({ price: null })],
      expected: [change({ field: "price", from: null, to: 1500, reason: "price-changed" })],
    },
    { title: "the supplier price is unknown", item: supplierItem({ price: null }), rows: [row({ price: 999 })], expected: [] },
    { title: "a zero supplier price is not a price", item: supplierItem({ price: 0 }), rows: [row({ price: 999 })], expected: [] },
    { title: "a zero supplier price read as a string", item: supplierItem({ price: "0.00" }), rows: [row()], expected: [] },
    { title: "a negative supplier price", item: supplierItem({ price: -5 }), rows: [row()], expected: [] },
    { title: "a non-numeric supplier price", item: supplierItem({ price: "n/a" }), rows: [row()], expected: [] },
    {
      title: "in stock to out of stock",
      item: supplierItem({ inStock: false }),
      rows: [row({ numberOf: 5 })],
      expected: [change({ field: "numberOf", from: 5, to: 0, reason: "supplier-out-of-stock" })],
    },
    { title: "out of stock and ours is already 0", item: supplierItem({ inStock: false }), rows: [row({ numberOf: 0 })], expected: [] },
    {
      title: "back in stock and ours is 0",
      item: supplierItem(),
      rows: [row({ numberOf: 0 })],
      expected: [change({ field: "numberOf", from: 0, to: RESTOCK_QUANTITY, reason: "supplier-in-stock" })],
    },
    { title: "back in stock and ours is 5", item: supplierItem(), rows: [row({ numberOf: 5 })], expected: [] },
    {
      title: "stock unknown leaves ours alone while the price follows the item",
      item: supplierItem({ inStock: null, price: 1700 }),
      rows: [row({ numberOf: 0 })],
      expected: [change({ field: "price", from: 1500, to: 1700, reason: "price-changed" })],
    },
    {
      title: "an out-of-stock item zeroes the stock and still sets the price",
      item: supplierItem({ price: 1400, inStock: false }),
      rows: [row({ numberOf: 3 })],
      expected: [
        change({ field: "price", from: 1500, to: 1400, reason: "price-changed" }),
        change({ field: "numberOf", from: 3, to: 0, reason: "supplier-out-of-stock" }),
      ],
    },
    {
      title: "an out-of-stock item with our stock at 0 changes only the price",
      item: supplierItem({ price: 1400, inStock: false }),
      rows: [row({ numberOf: 0 })],
      expected: [change({ field: "price", from: 1500, to: 1400, reason: "price-changed" })],
    },
    {
      title: "price and restock change together",
      item: supplierItem({ price: 1400 }),
      rows: [row({ numberOf: 0 })],
      expected: [
        change({ field: "price", from: 1500, to: 1400, reason: "price-changed" }),
        change({ field: "numberOf", from: 0, to: RESTOCK_QUANTITY, reason: "supplier-in-stock" }),
      ],
    },
    {
      title: "a gone item zeroes the stock and leaves the price",
      item: supplierItem({ state: "gone", price: 2000 }),
      rows: [row({ numberOf: 7 })],
      expected: [change({ field: "numberOf", from: 7, to: 0, reason: "supplier-gone" })],
    },
    { title: "a gone item with our stock at 0 needs nothing", item: supplierItem({ state: "gone" }), rows: [row({ numberOf: 0 })], expected: [] },
  ];

  for (const { title, item, rows, expected } of cases) {
    test(title, () => {
      assert.deepEqual(changesOf(item, rows), expected);
    });
  }

  const colourCases = [
    {
      title: "a colour disappeared from the options",
      item: supplierItem({ options: [COLOURS[1]] }),
      option: "Червоний",
      rows: [row({ numberOf: 4 })],
      expected: [change({ field: "numberOf", from: 4, to: 0, reason: "option-not-listed", option: "Червоний" })],
    },
    {
      title: "a colour came back while ours is 0",
      item: supplierItem({ options: COLOURS }),
      option: "червоний",
      rows: [row({ numberOf: 0 })],
      expected: [change({ field: "numberOf", from: 0, to: RESTOCK_QUANTITY, reason: "option-in-stock", option: "червоний" })],
    },
    { title: "a listed colour with stock is left alone", item: supplierItem({ options: COLOURS }), option: "Чорний", rows: [row({ numberOf: 2 })], expected: [] },
    {
      title: "the item is out of stock even if a colour was listed",
      item: supplierItem({ inStock: false, options: COLOURS }),
      option: "Чорний",
      rows: [row({ numberOf: 2 })],
      expected: [change({ field: "numberOf", from: 2, to: 0, reason: "supplier-out-of-stock", option: "Чорний" })],
    },
    {
      title: "a product without a colour follows the item stock",
      item: supplierItem({ options: [COLOURS[1]] }),
      option: null,
      rows: [row({ numberOf: 0 })],
      expected: [change({ field: "numberOf", from: 0, to: RESTOCK_QUANTITY, reason: "supplier-in-stock" })],
    },
    {
      title: "a sold-out colour still follows the model price",
      item: supplierItem({ price: 1600, options: [COLOURS[0]] }),
      option: "Рожевий",
      rows: [row({ numberOf: 0 })],
      expected: [change({ field: "price", from: 1500, to: 1600, reason: "price-changed" })],
    },
  ];

  for (const { title, item, option, rows, expected } of colourCases) {
    test(title, () => {
      assert.deepEqual(changesOf(item, rows, option), expected);
    });
  }

  test("locale and draft rows of one product give one change per field", () => {
    const rows = [row({ numberOf: 0 }), row({ numberOf: 0 }), row({ numberOf: 0, price: 1450 }), row({ numberOf: 0 })];
    assert.deepEqual(changesOf(supplierItem(), rows), [
      change({ field: "price", from: 1450, to: 1500, reason: "price-changed" }),
      change({ field: "numberOf", from: 0, to: RESTOCK_QUANTITY, reason: "supplier-in-stock" }),
    ]);
  });

  test("rows that disagree on stock are zeroed when the supplier is out, and left with a warning when it is in", () => {
    const rows = [row({ numberOf: 5 }), row({ numberOf: 0 })];
    assert.deepEqual(changesOf(supplierItem({ inStock: false }), rows), [change({ field: "numberOf", from: 5, to: 0, reason: "supplier-out-of-stock" })]);
    assert.deepEqual(changesOf(supplierItem({ state: "gone" }), [row({ numberOf: 0 }), row({ numberOf: 2 })]), [
      change({ field: "numberOf", from: 2, to: 0, reason: "supplier-gone" }),
    ]);
    const inStock = diffOne(supplierItem(), rows);
    assert.deepEqual(inStock.changes, [], "a restock needs every row at 0");
    assert.deepEqual(inStock.warnings.map((warning) => warning.code), ["stock-rows-differ"]);
  });

  describe("restock hold", () => {
    const NOW = new Date("2026-12-15T10:00:00.000Z");
    const heldRows = (until, fields = {}) => [row({ numberOf: 0, restockHeldUntil: until, ...fields }), row({ numberOf: 0, restockHeldUntil: until })];
    const run = (item, rows) => diffProduct({ documentId: "product-1", rows }, [link(item)], { now: NOW });

    test("an active hold keeps an in-stock supplier from restocking and warns once", () => {
      const result = run(supplierItem(), heldRows("2026-12-20T10:00:00.000Z"));
      assert.deepEqual(result.changes, []);
      assert.deepEqual(result.warnings.map((warning) => [warning.code, warning.until]), [["restock-held", "2026-12-20T10:00:00.000Z"]]);
      assert.match(result.warnings[0].message, /taken off sale by an order comment/);
    });

    test("the latest hold of the rows counts", () => {
      const rows = [row({ numberOf: 0, restockHeldUntil: "2026-12-10T10:00:00.000Z" }), row({ numberOf: 0, restockHeldUntil: new Date("2026-12-20T10:00:00.000Z") })];
      assert.deepEqual(run(supplierItem(), rows).warnings.map((warning) => warning.until), ["2026-12-20T10:00:00.000Z"]);
    });

    test("a hold in the past restocks as usual", () => {
      const result = run(supplierItem(), heldRows("2026-12-14T10:00:00.000Z"));
      assert.deepEqual(result.changes.map(brief), [change({ field: "numberOf", from: 0, to: RESTOCK_QUANTITY, reason: "supplier-in-stock" })]);
      assert.deepEqual(result.warnings, []);
    });

    test("a hold does not stop the price or zeroing", () => {
      const priced = run(supplierItem({ price: 1800 }), heldRows("2026-12-20T10:00:00.000Z"));
      assert.deepEqual(priced.changes.map((entry) => entry.field), ["price"]);
      const zeroed = run(supplierItem({ inStock: false }), [row({ numberOf: 5, restockHeldUntil: "2026-12-20T10:00:00.000Z" })]);
      assert.deepEqual(zeroed.changes.map(brief), [change({ field: "numberOf", from: 5, to: 0, reason: "supplier-out-of-stock" })]);
      assert.deepEqual(zeroed.warnings, []);
    });
  });

  test("option names compare in Unicode normal form", () => {
    const decomposed = "Сірий".normalize("NFD");
    assert.notEqual(decomposed, "Сірий");
    assert.deepEqual(changesOf(supplierItem({ options: [{ name: decomposed, id: "1" }] }), [row({ numberOf: 0 })], "Сірий"), [
      change({ field: "numberOf", from: 0, to: RESTOCK_QUANTITY, reason: "option-in-stock", option: "Сірий" }),
    ]);
    assert.deepEqual(changesOf(supplierItem({ options: [{ name: "Сірий", id: "1" }] }), [row({ numberOf: 3 })], decomposed), []);
  });

  for (const options of [[], null, undefined]) {
    test(`a colour keeps its stock, follows the item price and gets a warning when the item options are ${JSON.stringify(options)}`, () => {
      const result = diffOne(supplierItem({ price: 1600, options }), [row({ numberOf: 4 })], "Червоний");
      assert.deepEqual(result.changes.map(brief), [change({ field: "price", from: 1500, to: 1600, reason: "price-changed" })]);
      assert.deepEqual(
        result.warnings.map(({ code, option, message, supplierItemDocumentId }) => ({ code, option, message, supplierItemDocumentId })),
        [
          {
            code: "options-missing",
            option: "Червоний",
            message: "the supplier item lists no options, so the stock of this option is left unchanged",
            supplierItemDocumentId: "item-1",
          },
        ]
      );
    });
  }

  test("an item out of stock zeroes a colour even without options, and a gone item too", () => {
    for (const fields of [{ inStock: false }, { state: "gone" }]) {
      const result = diffOne(supplierItem({ options: [], ...fields }), [row({ numberOf: 2 })], "Червоний");
      assert.equal(result.changes.length, 1);
      assert.equal(result.changes[0].to, 0);
      assert.deepEqual(result.warnings, []);
    }
  });

  test("a stale own link changes nothing and warns about nothing, the run lists the item instead", () => {
    const result = diffProduct({ documentId: "p", rows: [row({ numberOf: 3, price: 1 })] }, [link(supplierItem({ inStock: false }), null, { fresh: false, staleReason: "page-error" })]);
    assert.deepEqual(result, { changes: [], warnings: [] });
  });

  test("a change names its link, item and source", () => {
    const [price] = diffOne(supplierItem({ price: 1600 }), [row()]).changes;
    assert.deepEqual(price, {
      productDocumentId: "product-1",
      supplierItemDocumentId: "item-1",
      itemName: "Wing",
      itemUrl: "https://supplier.test/1/",
      option: null,
      linkCount: 1,
      field: "price",
      from: 1500,
      to: 1600,
      reason: "price-changed",
      sources: [
        {
          supplierDocumentId: null,
          supplierName: null,
          supplierItemDocumentId: "item-1",
          itemName: "Wing",
          itemUrl: "https://supplier.test/1/",
          option: null,
          verdict: "in",
          reason: "supplier-in-stock",
        },
      ],
    });
  });

  test("no links, no changes", () => {
    assert.deepEqual(diffProduct({ documentId: "p", rows: [row({ numberOf: 0 })] }, []), { changes: [], warnings: [] });
  });

  test("does not change its inputs", () => {
    const item = supplierItem({ price: 1700, options: COLOURS });
    const links = [link(item, "Чорний")];
    const rows = [row({ numberOf: 0 })];
    const snapshot = JSON.stringify([links, rows]);
    diffProduct({ documentId: "p", rows }, links);
    assert.equal(JSON.stringify([links, rows]), snapshot);
  });
});

describe("diffProduct across suppliers", () => {
  const kalyanchik = { id: 1, documentId: "kal", name: "Kalyanchik", priority: 1 };
  const storm = { id: 2, documentId: "storm", name: "Storm Hookah", priority: 2 };
  const itemA = (fields = {}) => supplierItem({ id: 11, documentId: "a", name: "Aroma at Kalyanchik", price: 2000, ...fields });
  const itemB = (fields = {}) => supplierItem({ id: 21, documentId: "b", name: "Aroma at Storm", price: 2100, ...fields });
  const linkA = (fields = {}, extra = {}) => link(itemA(fields), extra.option ?? null, { supplier: kalyanchik, own: true, ...extra });
  const linkB = (fields = {}, extra = {}) => link(itemB(fields), extra.option ?? null, { supplier: storm, own: false, ...extra });
  const diff = (rows, links) => diffProduct({ documentId: "p", rows }, links);
  const fields = (result) => result.changes.map((entry) => [entry.field, entry.from, entry.to, entry.reason, entry.sources.map((source) => source.supplierName)]);

  test("A in stock and B out of stock keeps or restores 10", () => {
    assert.deepEqual(fields(diff([row({ numberOf: 0, price: 2000 })], [linkA(), linkB({ inStock: false })])), [
      ["numberOf", 0, 10, "supplier-in-stock", ["Kalyanchik"]],
    ]);
    assert.deepEqual(fields(diff([row({ numberOf: 0, price: 2100 })], [linkA({ inStock: false }), linkB()])), [
      ["numberOf", 0, 10, "supplier-in-stock", ["Storm Hookah"]],
    ]);
    assert.deepEqual(diff([row({ numberOf: 10, price: 2000 })], [linkA(), linkB({ inStock: false })]).changes, []);
  });

  test("A out and B out, both fresh, zeroes the stock and names both", () => {
    const result = diff([row({ numberOf: 10, price: 2000 })], [linkA({ inStock: false }), linkB({ state: "gone" })]);
    assert.deepEqual(fields(result), [["numberOf", 10, 0, "all-suppliers-out", ["Kalyanchik", "Storm Hookah"]]]);
    assert.deepEqual(result.changes[0].sources.map((source) => source.reason), ["supplier-out-of-stock", "supplier-gone"]);
    assert.equal(result.changes[0].supplierItemDocumentId, "a", "the own item stands for the change");
    assert.deepEqual(result.warnings, []);
  });

  test("A out and B stale leaves the stock and warns about B", () => {
    const result = diff([row({ numberOf: 10, price: 2000 })], [linkA({ inStock: false }), linkB({}, { fresh: false, staleReason: "no-successful-full-run" })]);
    assert.deepEqual(result.changes, []);
    assert.deepEqual(
      result.warnings.map((warning) => [warning.code, warning.held, warning.staleSources.map((source) => [source.supplierName, source.reason])]),
      [["other-supplier-stale", { stock: true, price: false }, [["Storm Hookah", "no-successful-full-run"]]]]
    );
    assert.deepEqual(diff([row({ numberOf: 0, price: 2000 })], [linkA({ inStock: false }), linkB({}, { fresh: false })]), { changes: [], warnings: [] }, "nothing to zero, nothing to say");
  });

  test("A out and B with unknown stock leaves the stock without a stale warning", () => {
    assert.deepEqual(diff([row({ numberOf: 10, price: 2000 })], [linkA({ inStock: false }), linkB({ inStock: null })]), { changes: [], warnings: [] });
  });

  test("a stale link never blocks a restock from a fresh one", () => {
    assert.deepEqual(fields(diff([row({ numberOf: 0, price: 2100 })], [linkA({}, { fresh: false, staleReason: "page-error" }), linkB()])), [
      ["numberOf", 0, 10, "supplier-in-stock", ["Storm Hookah"]],
    ]);
  });

  test("colours are matched per link with that supplier's colour name", () => {
    const red = (supplierOptions) => [
      linkA({ options: [{ name: "Червоний" }] }, { option: supplierOptions[0] }),
      linkB({ options: [{ name: "Red" }] }, { option: supplierOptions[1] }),
    ];
    assert.deepEqual(diff([row({ numberOf: 10, price: 2100 })], red(["Синій", "red"])).changes, [], "Storm still has red");
    const out = diff([row({ numberOf: 10, price: 2000 })], red(["Синій", "Blue"]));
    assert.deepEqual(fields(out), [["numberOf", 10, 0, "all-suppliers-out", ["Kalyanchik", "Storm Hookah"]]]);
    assert.deepEqual(out.changes[0].sources.map((source) => [source.option, source.reason]), [
      ["Синій", "option-not-listed"],
      ["Blue", "option-not-listed"],
    ]);
    assert.deepEqual(fields(diff([row({ numberOf: 0, price: 2100 })], red([" синій ", " RED "]))), [["numberOf", 0, 10, "option-in-stock", ["Storm Hookah"]]]);
  });

  test("the price follows the in-stock supplier with the lowest priority number", () => {
    assert.deepEqual(fields(diff([row({ price: 1000 })], [linkA(), linkB()])), [["price", 1000, 2000, "price-changed", ["Kalyanchik"]]]);
    assert.deepEqual(fields(diff([row({ price: 1000 })], [linkB(), linkA()])), [["price", 1000, 2000, "price-changed", ["Kalyanchik"]]], "the order of the links does not matter");
    assert.deepEqual(fields(diff([row({ price: 1000 })], [linkA({ inStock: false }), linkB()])), [["price", 1000, 2100, "price-changed", ["Storm Hookah"]]], "the out-of-stock main supplier gives way");
    assert.deepEqual(fields(diff([row({ price: 1000 })], [linkA({ state: "gone" }), linkB()])), [["price", 1000, 2100, "price-changed", ["Storm Hookah"]]]);
    const cheaperStorm = { ...storm, priority: 0 };
    assert.deepEqual(fields(diff([row({ price: 1000 })], [linkA(), linkB({}, { supplier: cheaperStorm })])), [["price", 1000, 2100, "price-changed", ["Storm Hookah"]]]);
  });

  test("while nobody has it, the price follows the best-ranked fresh supplier that is not gone", () => {
    const out = { inStock: false };
    assert.deepEqual(fields(diff([row({ price: 1000, numberOf: 0 })], [linkA(out), linkB(out)])), [["price", 1000, 2000, "price-changed", ["Kalyanchik"]]]);
    assert.deepEqual(fields(diff([row({ price: 1000, numberOf: 0 })], [linkA({ state: "gone" }), linkB(out)])), [["price", 1000, 2100, "price-changed", ["Storm Hookah"]]]);
    assert.deepEqual(fields(diff([row({ price: 1000, numberOf: 0 })], [linkA({ ...out, price: null }), linkB(out)])), [["price", 1000, 2100, "price-changed", ["Storm Hookah"]]]);
    assert.deepEqual(diff([row({ price: 1000, numberOf: 0 })], [linkA({ state: "gone" }), linkB({ state: "gone" })]).changes, [], "gone everywhere: the price stays");
    const held = diff([row({ price: 1000, numberOf: 0 })], [linkA(out, { own: false, fresh: false, staleReason: "page-error" }), linkB(out, { own: true })]);
    assert.deepEqual(held.changes, [], "a stale better-ranked supplier holds the price");
    assert.deepEqual(held.warnings.map((warning) => [warning.code, warning.held]), [["other-supplier-stale", { stock: false, price: true }]]);
  });

  test("colour variants of one model keep the model price when one colour is sold out", () => {
    const colours = { options: [{ name: "Чорний" }] };
    const black = diff([row({ price: 1000, numberOf: 2 })], [linkA(colours, { option: "Чорний" })]);
    const red = diff([row({ price: 1000, numberOf: 2 })], [linkA(colours, { option: "Червоний" })]);
    assert.deepEqual(fields(black), [["price", 1000, 2000, "price-changed", ["Kalyanchik"]]]);
    assert.deepEqual(fields(red), [
      ["price", 1000, 2000, "price-changed", ["Kalyanchik"]],
      ["numberOf", 2, 0, "option-not-listed", ["Kalyanchik"]],
    ]);
  });

  test("an in-stock best-ranked supplier without a price keeps the price and warns instead of using another supplier", () => {
    const result = diff([row({ price: 1000 })], [linkA({ price: null }), linkB()]);
    assert.deepEqual(result.changes, []);
    assert.deepEqual(
      result.warnings.map((warning) => [warning.code, warning.supplierItemDocumentId, warning.supplierName]),
      [["price-missing", "a", "Kalyanchik"]]
    );
  });

  test("a colour on a link to a supplier whose items are whole models is ignored", () => {
    const modelLevel = { ...storm, hasOptions: false };
    const result = diff([row({ price: 2100, numberOf: 0 })], [linkB({ options: [] }, { supplier: modelLevel, option: "Red", own: true })]);
    assert.deepEqual(fields(result), [["numberOf", 0, 10, "supplier-in-stock", ["Storm Hookah"]]]);
    assert.equal(result.changes[0].option, null);
    assert.deepEqual(result.warnings, [], "no options-missing warning");
    const out = diff([row({ price: 2100, numberOf: 3 })], [linkB({ inStock: false, options: [] }, { supplier: modelLevel, option: "Red", own: true })]);
    assert.deepEqual(fields(out), [["numberOf", 3, 0, "supplier-out-of-stock", ["Storm Hookah"]]]);
  });

  test("equal priorities fall back to the older supplier, then the older item", () => {
    const same = { ...storm, priority: 1 };
    assert.deepEqual(fields(diff([row({ price: 1000 })], [linkB({}, { supplier: same }), linkA()])), [["price", 1000, 2000, "price-changed", ["Kalyanchik"]]]);
    const unset = [{ ...kalyanchik, priority: null }, { ...storm, priority: null }];
    assert.deepEqual(rankLinks([linkB({}, { supplier: unset[1] }), linkA({}, { supplier: unset[0] })]).map((entry) => entry.item.documentId), ["a", "b"]);
    const second = link(supplierItem({ id: 5, documentId: "a0", price: 1900 }), null, { supplier: kalyanchik, own: true });
    assert.deepEqual(rankLinks([linkA(), second]).map((entry) => entry.item.documentId), ["a0", "a"]);
  });

  test("a stale better-ranked supplier holds the price back", () => {
    const own = diff([row({ price: 1000 })], [linkA({}, { fresh: false, staleReason: "page-error" }), linkB()]);
    assert.deepEqual(own, { changes: [], warnings: [] }, "the run lists its own stale item");
    const other = diff([row({ price: 1000 })], [linkA({}, { own: false, fresh: false, staleReason: "full-run-too-old" }), linkB({}, { own: true })]);
    assert.deepEqual(other.changes, []);
    assert.deepEqual(other.warnings.map((warning) => [warning.code, warning.held]), [["other-supplier-stale", { stock: false, price: true }]]);
    const worse = diff([row({ price: 1000 })], [linkA(), linkB({}, { fresh: false })]);
    assert.deepEqual(fields(worse), [["price", 1000, 2000, "price-changed", ["Kalyanchik"]]], "a stale worse-ranked supplier does not matter");
  });

  test("a link without its supplier item is a broken link and blocks zeroing", () => {
    const broken = { item: null, supplier: null, option: null, own: false, fresh: false, staleReason: "link-broken" };
    const result = diff([row({ numberOf: 5, price: 2000 })], [linkA({ inStock: false }), broken]);
    assert.deepEqual(result.changes, []);
    assert.deepEqual(result.warnings.map((warning) => [warning.code, warning.supplierItemDocumentId]), [["broken-link", "a"]]);
  });
});

describe("supplier data freshness", () => {
  const now = Date.parse("2026-12-10T03:00:00.000Z");
  const runAt = "2026-12-09T03:00:00.000Z";
  const supplier = (fields = {}) => ({ id: 2, documentId: "storm", enabled: true, mode: "apply", intervalDays: 7, lastFullRunAt: runAt, lastFullRunStatus: "ok", ...fields });
  const item = (fields = {}) => ({ id: 1, documentId: "b", state: "linked", lastSeenAt: runAt, lastPageAt: runAt, lastPageError: null, watchDocumentId: "w1", ...fields });
  const reason = (itemFields, supplierFields) => otherSupplierStaleReason({ item: item(itemFields), supplier: supplier(supplierFields) }, now);

  test("an item seen and read in the supplier's latest good full run is fresh", () => {
    for (const status of ["ok", "partial"]) assert.equal(reason({}, { lastFullRunStatus: status }), null, status);
    assert.equal(reason({ lastSeenAt: "2026-12-09T03:10:00.000Z", lastPageAt: "2026-12-09T03:10:00.000Z" }), null, "a later run is fresher still");
  });

  test("anything else is stale, with a reason", () => {
    assert.equal(reason({}, { enabled: false }), "supplier-disabled");
    assert.equal(reason({}, { lastFullRunStatus: "failed" }), "no-successful-full-run");
    assert.equal(reason({}, { lastFullRunStatus: "skipped" }), "no-successful-full-run");
    assert.equal(reason({}, { lastFullRunStatus: "blocked" }), "no-successful-full-run", "a blocked run may have read bad data");
    assert.equal(reason({}, { lastFullRunAt: null }), "no-successful-full-run");
    assert.equal(reason({ lastSeenAt: "2026-12-08T03:00:00.000Z" }), "not-seen-this-run");
    assert.equal(reason({ lastPageAt: "2026-12-08T03:00:00.000Z" }), "page-not-read-this-run");
    assert.equal(reason({ lastPageError: { status: 500 } }), "page-error");
    assert.equal(otherSupplierStaleReason({ item: null, supplier: null }, now), "link-broken");
  });

  test("a gone item counts as out whatever its dates", () => {
    assert.equal(reason({ state: "gone", lastSeenAt: null, lastPageAt: null }), null);
    assert.equal(reason({ state: "gone" }, { lastFullRunStatus: "failed" }), "no-successful-full-run");
  });

  test("a full run older than two intervals and a day is too old", () => {
    assert.equal(freshnessWindowMs({ intervalDays: 7 }), 15 * 24 * 60 * 60 * 1000);
    assert.equal(freshnessWindowMs({ intervalDays: null }), 15 * 24 * 60 * 60 * 1000);
    const day = 24 * 60 * 60 * 1000;
    assert.equal(reason({}, { intervalDays: 1 }), null);
    assert.equal(otherSupplierStaleReason({ item: item(), supplier: supplier({ intervalDays: 1 }) }, Date.parse(runAt) + 3 * day + 1), "full-run-too-old");
  });

  test("the running supplier's own links follow this run and its watches", () => {
    const context = { supplierDocumentId: "storm", runTime: Date.parse(runAt), now };
    const own = (fields) => classifyLink({ item: item(fields), supplier: supplier() }, context, new Set(["w1"]));
    assert.deepEqual([own({}).own, own({}).fresh, own({}).staleReason], [true, true, null]);
    assert.equal(own({ watchDocumentId: "w2" }).staleReason, "held-back");
    assert.equal(own({ lastPageAt: null }).staleReason, "page-not-read-this-run");
    const other = classifyLink({ item: item(), supplier: supplier({ documentId: "kal" }) }, context, new Set(["w1"]));
    assert.deepEqual([other.own, other.fresh], [false, true]);
  });
});

describe("suppliers that take no part in a decision", () => {
  const runAt = "2026-12-09T03:00:00.000Z";
  const context = { supplierDocumentId: "kal", runTime: Date.parse(runAt), now: Date.parse("2026-12-10T03:00:00.000Z") };
  const supplier = (fields) => ({ id: 1, documentId: "kal", name: "Kalyanchik", priority: 1, enabled: true, mode: "apply", lastFullRunAt: runAt, lastFullRunStatus: "ok", ...fields });
  const item = (fields) => ({ id: 1, documentId: "a", name: "Aroma", price: 2000, inStock: false, options: [], state: "linked", lastSeenAt: runAt, lastPageAt: runAt, lastPageError: null, watchDocumentId: "w1", ...fields });
  const kal = { option: null, item: item(), supplier: supplier() };
  const other = (supplierFields, itemFields = {}) => ({
    option: null,
    item: item({ id: 2, documentId: "b", price: 1500, inStock: true, ...itemFields }),
    supplier: supplier({ id: 2, documentId: "storm", name: "Storm Hookah", priority: 0, ...supplierFields }),
  });
  const plan = (links, rows = [row({ numberOf: 5, price: 2000 })]) =>
    planChanges({ workList: { products: [{ documentId: "p", rows, links }], context }, watchDocumentIds: new Set(["w1"]) });
  const brief2 = (result) => result.changes.map((entry) => [entry.field, entry.from, entry.to, entry.reason]);

  for (const [title, fields, reason] of [
    ["in report mode", { mode: "report" }, "supplier-report-mode"],
    ["disabled", { enabled: false }, "supplier-disabled"],
  ]) {
    test(`a supplier ${title} is left out: no stock, no price, no stale warning`, () => {
      const result = plan([kal, other(fields)]);
      assert.deepEqual(brief2(result), [["numberOf", 5, 0, "supplier-out-of-stock"]], "Kalyanchik decides alone");
      assert.equal(result.changes[0].linkCount, 1);
      assert.deepEqual(result.warnings, []);
      assert.deepEqual(result.unusedSuppliers, [{ supplierDocumentId: "storm", supplierName: "Storm Hookah", reason, products: 1 }]);
      const stale = plan([kal, other({ ...fields, lastFullRunStatus: "failed" })]);
      assert.deepEqual(stale.warnings, [], "its stale data is not mentioned either");
    });
  }

  test("an item a person ignored is left out like an absent link, whichever supplier it belongs to", () => {
    const ignoredOwn = { ...kal, item: item({ inStock: true, price: 2500, state: "ignored", ignoredBy: "person" }) };
    const alone = plan([ignoredOwn]);
    assert.deepEqual(alone.changes, [], "no usable link left: the product is not zeroed or repriced");
    assert.deepEqual(alone.warnings, []);
    assert.deepEqual(alone.unusedSuppliers, [{ supplierDocumentId: "kal", supplierName: "Kalyanchik", reason: "item-ignored", products: 1 }]);

    const withOther = plan([ignoredOwn, other({ priority: 5 }, { inStock: false })], [row({ numberOf: 5, price: 2000 })]);
    assert.deepEqual(brief2(withOther), [
      ["price", 2000, 1500, "price-changed"],
      ["numberOf", 5, 0, "supplier-out-of-stock"],
    ], "the other supplier decides alone");
    assert.equal(withOther.changes[0].linkCount, 1);

    const ignoredOther = plan([kal, other({}, { state: "ignored", ignoredBy: null })]);
    assert.deepEqual(brief2(ignoredOther), [["numberOf", 5, 0, "supplier-out-of-stock"]]);
    assert.deepEqual(ignoredOther.unusedSuppliers.map((entry) => [entry.supplierDocumentId, entry.reason]), [["storm", "item-ignored"]]);

    const goneIgnored = plan([{ ...kal, item: item({ state: "gone", stateBeforeGone: "ignored" }) }]);
    assert.deepEqual(goneIgnored.changes, [], "a gone item that comes back ignored does not zero the product");
  });

  test("an item a rule ignored still counts", () => {
    const result = plan([{ ...kal, item: item({ state: "ignored", ignoredBy: "rule" }) }]);
    assert.deepEqual(brief2(result), [["numberOf", 5, 0, "supplier-out-of-stock"]]);
    assert.deepEqual(result.unusedSuppliers, []);
  });

  test("one supplier is listed once per reason it was left out", () => {
    const result = plan([other({ mode: "report" }), other({ mode: "report" }, { id: 3, documentId: "c", state: "ignored", ignoredBy: "person" }), kal]);
    assert.deepEqual(
      result.unusedSuppliers.map((entry) => [entry.supplierDocumentId, entry.reason, entry.products]),
      [
        ["storm", "supplier-report-mode", 1],
        ["storm", "item-ignored", 1],
      ]
    );
  });

  test("the running supplier's own links count whatever its mode", () => {
    const result = plan([{ ...kal, supplier: supplier({ mode: "report" }) }]);
    assert.deepEqual(brief2(result), [["numberOf", 5, 0, "supplier-out-of-stock"]]);
    assert.deepEqual(result.unusedSuppliers, []);
  });

  test("a blocked other supplier is stale even when its data looks good", () => {
    const result = plan([kal, other({ lastFullRunStatus: "blocked" }, { inStock: false, price: 1 })], [row({ numberOf: 5, price: 1000 })]);
    assert.deepEqual(result.changes, []);
    assert.deepEqual(
      result.warnings.map((warning) => [warning.code, warning.held, warning.staleSources.map((source) => source.reason)]),
      [["other-supplier-stale", { stock: true, price: true }, ["no-successful-full-run"]]]
    );
  });
});

describe("supplier adapters and colour options", () => {
  test("every registered adapter says whether its items have colour options", () => {
    for (const name of ADAPTER_NAMES) assert.equal(typeof getAdapter(name).hasOptions, "boolean", name);
    assert.equal(adapterHasOptions("kalyanchik-opt"), true);
  });

  test("an adapter that is not registered in this build keeps colour links", () => {
    assert.equal(adapterHasOptions("not-in-this-build"), true);
    assert.equal(adapterHasOptions(null), true);
  });
});
