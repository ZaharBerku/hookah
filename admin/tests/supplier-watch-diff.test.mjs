import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, test } from "node:test";

const require = createRequire(import.meta.url);
const { RESTOCK_QUANTITY, diffSupplierItem } = require("../src/supplier-watch/diff.js");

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

  test("the lowest stock of a document's rows decides, like the order code", () => {
    const rows = [product({ numberOf: 4 }), product({ numberOf: 0 })];
    assert.deepEqual(diffSupplierItem(supplierItem(), rows), [
      change({ field: "numberOf", from: 0, to: RESTOCK_QUANTITY, reason: "supplier-in-stock" }),
    ]);
  });

  test("does not change its inputs", () => {
    const item = supplierItem({ price: 1700, options: COLOURS });
    const products = [product({ supplierOption: "Чорний", numberOf: 0 })];
    const snapshot = JSON.stringify([item, products]);
    diffSupplierItem(item, products);
    assert.equal(JSON.stringify([item, products]), snapshot);
  });
});
