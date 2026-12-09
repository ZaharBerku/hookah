import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, test } from "node:test";

const require = createRequire(import.meta.url);
const { RESTOCK_QUANTITY, diffSupplierItem, diffSupplierItemWithWarnings } = require("../src/supplier-watch/diff.js");

const supplierItem = (fields = {}) => ({
  documentId: "item-1",
  price: 1500,
  inStock: true,
  options: [],
  state: "linked",
  ...fields,
});
const product = (fields = {}) => ({ documentId: "product-1", price: 1500, numberOf: 10, supplierOption: null, ...fields });
const change = (fields) => ({ productDocumentId: "product-1", supplierItemDocumentId: "item-1", option: null, ...fields });
const COLOURS = [
  { name: "Червоний", id: "8081" },
  { name: "Чорний", id: "8032" },
];

describe("diffSupplierItem", () => {
  const cases = [
    { title: "nothing differs", item: supplierItem(), products: [product()], expected: [] },
    {
      title: "the supplier price changed",
      item: supplierItem({ price: 1650 }),
      products: [product()],
      expected: [change({ field: "price", from: 1500, to: 1650, reason: "price-changed" })],
    },
    {
      title: "decimal prices read as strings compare by value",
      item: supplierItem({ price: "1500.00" }),
      products: [product({ price: "1500" })],
      expected: [],
    },
    {
      title: "our product has no price yet",
      item: supplierItem(),
      products: [product({ price: null })],
      expected: [change({ field: "price", from: null, to: 1500, reason: "price-changed" })],
    },
    { title: "the supplier price is unknown", item: supplierItem({ price: null }), products: [product({ price: 999 })], expected: [] },
    { title: "a zero supplier price is not a price", item: supplierItem({ price: 0 }), products: [product({ price: 999 })], expected: [] },
    { title: "a zero supplier price read as a string", item: supplierItem({ price: "0.00" }), products: [product()], expected: [] },
    { title: "a negative supplier price", item: supplierItem({ price: -5 }), products: [product()], expected: [] },
    { title: "a missing supplier price", item: supplierItem({ price: undefined }), products: [product({ price: null })], expected: [] },
    { title: "a non-numeric supplier price", item: supplierItem({ price: "n/a" }), products: [product()], expected: [] },
    {
      title: "in stock to out of stock",
      item: supplierItem({ inStock: false }),
      products: [product({ numberOf: 5 })],
      expected: [change({ field: "numberOf", from: 5, to: 0, reason: "supplier-out-of-stock" })],
    },
    { title: "out of stock and ours is already 0", item: supplierItem({ inStock: false }), products: [product({ numberOf: 0 })], expected: [] },
    {
      title: "back in stock and ours is 0",
      item: supplierItem(),
      products: [product({ numberOf: 0 })],
      expected: [change({ field: "numberOf", from: 0, to: RESTOCK_QUANTITY, reason: "supplier-in-stock" })],
    },
    { title: "back in stock and ours is 5", item: supplierItem(), products: [product({ numberOf: 5 })], expected: [] },
    { title: "stock unknown leaves ours alone", item: supplierItem({ inStock: null }), products: [product({ numberOf: 0 })], expected: [] },
    {
      title: "price and stock change together",
      item: supplierItem({ price: 1400, inStock: false }),
      products: [product({ numberOf: 3 })],
      expected: [
        change({ field: "price", from: 1500, to: 1400, reason: "price-changed" }),
        change({ field: "numberOf", from: 3, to: 0, reason: "supplier-out-of-stock" }),
      ],
    },
    {
      title: "a colour disappeared from the options",
      item: supplierItem({ options: [COLOURS[1]] }),
      products: [product({ supplierOption: "Червоний", numberOf: 4 })],
      expected: [change({ field: "numberOf", from: 4, to: 0, reason: "option-not-listed", option: "Червоний" })],
    },
    {
      title: "a colour came back while ours is 0",
      item: supplierItem({ options: COLOURS }),
      products: [product({ supplierOption: " червоний ", numberOf: 0 })],
      expected: [change({ field: "numberOf", from: 0, to: RESTOCK_QUANTITY, reason: "option-in-stock", option: "червоний" })],
    },
    {
      title: "a listed colour with stock is left alone",
      item: supplierItem({ options: COLOURS }),
      products: [product({ supplierOption: "Чорний", numberOf: 2 })],
      expected: [],
    },
    {
      title: "the item is out of stock even if a colour was listed",
      item: supplierItem({ inStock: false, options: COLOURS }),
      products: [product({ supplierOption: "Чорний", numberOf: 2 })],
      expected: [change({ field: "numberOf", from: 2, to: 0, reason: "supplier-out-of-stock", option: "Чорний" })],
    },
    {
      title: "a product without supplierOption follows the item stock",
      item: supplierItem({ options: [COLOURS[1]] }),
      products: [product({ supplierOption: "", numberOf: 0 })],
      expected: [change({ field: "numberOf", from: 0, to: RESTOCK_QUANTITY, reason: "supplier-in-stock" })],
    },
    {
      title: "a gone item zeroes the stock and leaves the price",
      item: supplierItem({ state: "gone", price: 2000 }),
      products: [product({ numberOf: 7 })],
      expected: [change({ field: "numberOf", from: 7, to: 0, reason: "supplier-gone" })],
    },
    { title: "a gone item with our stock at 0 needs nothing", item: supplierItem({ state: "gone" }), products: [product({ numberOf: 0 })], expected: [] },
    { title: "no linked products", item: supplierItem({ price: 1 }), products: [], expected: [] },
  ];

  for (const { title, item, products, expected } of cases) {
    test(title, () => {
      assert.deepEqual(diffSupplierItem(item, products), expected);
    });
  }

  test("colour variants of one item get their own stock", () => {
    const changes = diffSupplierItem(supplierItem({ price: 1600, options: [COLOURS[0]] }), [
      product({ documentId: "red", supplierOption: "Червоний", numberOf: 0 }),
      product({ documentId: "black", supplierOption: "Чорний", numberOf: 3 }),
      product({ documentId: "pink", supplierOption: "Рожевий", numberOf: 0 }),
    ]);
    assert.deepEqual(
      changes.map(({ productDocumentId, field, to, reason }) => [productDocumentId, field, to, reason]),
      [
        ["red", "price", 1600, "price-changed"],
        ["red", "numberOf", RESTOCK_QUANTITY, "option-in-stock"],
        ["black", "price", 1600, "price-changed"],
        ["black", "numberOf", 0, "option-not-listed"],
        ["pink", "price", 1600, "price-changed"],
      ]
    );
  });

  test("locale and draft rows of one product give one change per field", () => {
    const rows = [
      product({ numberOf: 0, price: 1500 }),
      product({ numberOf: 0, price: 1500 }),
      product({ numberOf: 0, price: 1450 }),
      product({ numberOf: 0, price: 1500, supplierOption: null }),
    ];
    assert.deepEqual(diffSupplierItem(supplierItem(), rows), [
      change({ field: "price", from: 1450, to: 1500, reason: "price-changed" }),
      change({ field: "numberOf", from: 0, to: RESTOCK_QUANTITY, reason: "supplier-in-stock" }),
    ]);
  });

  test("rows that disagree on stock are zeroed when the supplier is out, and left with a warning when it is in", () => {
    const rows = [product({ numberOf: 5 }), product({ numberOf: 0 })];
    assert.deepEqual(diffSupplierItem(supplierItem({ inStock: false }), rows), [
      change({ field: "numberOf", from: 5, to: 0, reason: "supplier-out-of-stock" }),
    ]);
    assert.deepEqual(diffSupplierItem(supplierItem({ state: "gone" }), [product({ numberOf: 0 }), product({ numberOf: 2 })]), [
      change({ field: "numberOf", from: 2, to: 0, reason: "supplier-gone" }),
    ]);
    const inStock = diffSupplierItemWithWarnings(supplierItem(), rows);
    assert.deepEqual(inStock.changes, [], "a restock needs every row at 0");
    assert.deepEqual(inStock.warnings.map((warning) => warning.code), ["stock-rows-differ"]);
    assert.deepEqual(diffSupplierItem(supplierItem(), [product({ numberOf: 0 }), product({ numberOf: 0 })]), [
      change({ field: "numberOf", from: 0, to: RESTOCK_QUANTITY, reason: "supplier-in-stock" }),
    ]);
  });

  test("option names compare in Unicode normal form", () => {
    const decomposed = "Сірий".normalize("NFD");
    assert.notEqual(decomposed, "Сірий");
    assert.deepEqual(
      diffSupplierItem(supplierItem({ options: [{ name: decomposed, id: "1" }] }), [product({ supplierOption: "Сірий", numberOf: 0 })]),
      [change({ field: "numberOf", from: 0, to: RESTOCK_QUANTITY, reason: "option-in-stock", option: "Сірий" })]
    );
    assert.deepEqual(
      diffSupplierItem(supplierItem({ options: [{ name: "Сірий", id: "1" }] }), [product({ supplierOption: decomposed, numberOf: 3 })]),
      []
    );
  });

  for (const options of [[], null, undefined]) {
    test(`a product with supplierOption keeps its stock and gets a warning when the item options are ${JSON.stringify(options)}`, () => {
      const item = supplierItem({ price: 1600, options });
      const products = [
        product({ documentId: "red", supplierOption: "Червоний", numberOf: 4 }),
        product({ documentId: "plain", supplierOption: null, numberOf: 0 }),
      ];
      const result = diffSupplierItemWithWarnings(item, products);
      assert.deepEqual(
        result.changes.map(({ productDocumentId, field, to, reason }) => [productDocumentId, field, to, reason]),
        [
          ["red", "price", 1600, "price-changed"],
          ["plain", "price", 1600, "price-changed"],
          ["plain", "numberOf", RESTOCK_QUANTITY, "supplier-in-stock"],
        ]
      );
      assert.deepEqual(result.warnings, [
        {
          productDocumentId: "red",
          supplierItemDocumentId: "item-1",
          code: "options-missing",
          option: "Червоний",
          message: "the supplier item lists no options, so the stock of this option is left unchanged",
        },
      ]);
      assert.deepEqual(diffSupplierItem(item, products), result.changes);
    });
  }

  test("an item out of stock zeroes an option product even without options, and a gone item too", () => {
    for (const fields of [{ inStock: false }, { state: "gone" }]) {
      const result = diffSupplierItemWithWarnings(supplierItem({ options: [], ...fields }), [
        product({ supplierOption: "Червоний", numberOf: 2 }),
      ]);
      assert.equal(result.changes.length, 1);
      assert.equal(result.changes[0].to, 0);
      assert.deepEqual(result.warnings, []);
    }
  });

  test("without warnings the result has an empty list", () => {
    assert.deepEqual(diffSupplierItemWithWarnings(supplierItem(), [product()]), { changes: [], warnings: [] });
  });

  test("does not change its inputs", () => {
    const item = supplierItem({ price: 1700, options: COLOURS });
    const products = [product({ supplierOption: "Чорний", numberOf: 0 })];
    const snapshot = JSON.stringify([item, products]);
    diffSupplierItem(item, products);
    assert.equal(JSON.stringify([item, products]), snapshot);
  });
});
