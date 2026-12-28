import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, test } from "node:test";

const require = createRequire(import.meta.url);
const { planItemChange } = require("../src/supplier-watch/item-change.js");

const RUN_AT = new Date("2026-12-09T03:00:00.000Z");
const URL = "https://supplier.test/1_item/";
const EXCLUDED = [{ code: "brand-excluded", value: "Hornet" }];

const stored = (fields = {}) => ({
  id: 1,
  documentId: "item1",
  externalId: "1",
  url: URL,
  name: "Hornet Mini",
  brand: "Hornet",
  model: "Mini",
  price: 1000,
  costPrice: 700,
  inStock: true,
  options: [{ name: "Black", id: "7" }],
  state: "new",
  ignoredBy: null,
  stateBeforeGone: null,
  watchId: 10,
  lastChange: null,
  reportedNewAt: "2026-12-01T03:00:00.000Z",
  lastPageError: null,
  ...fields,
});

const pageOf = (fields = {}) => ({
  externalId: "1",
  name: "Hornet Mini",
  brand: "Hornet",
  model: "Mini",
  price: 1000,
  inStock: true,
  options: [{ name: "Black", id: "7" }],
  ...fields,
});

const plan = (item, { page = pageOf(), reasons = [], ...rest } = {}) =>
  planItemChange({
    item,
    url: URL,
    page,
    pageError: null,
    retailInvalid: false,
    cost: null,
    owner: { id: 10, documentId: "watch10" },
    linked: false,
    runAt: RUN_AT,
    reasonsFor: () => reasons,
    ...rest,
  });

describe("supplier item changes", () => {
  test("an item that stayed the same needs no write", () => {
    const item = Object.freeze(stored());
    const result = plan(item, { page: pageOf({ price: "1000.004", options: [{ name: "Black", id: "7", extra: true }] }), cost: 700.001 });
    assert.deepEqual(result.data, {});
    assert.deepEqual([result.changed, result.stateChanged, result.returned, result.reportNew], [false, false, false, false]);
  });

  test("a page without a brand, model or valid price keeps the stored ones", () => {
    const { changes, data } = plan(stored(), { page: pageOf({ brand: null, model: "", price: 0, inStock: false }) });
    assert.deepEqual(changes, { model: { from: "Mini", to: "" }, inStock: { from: true, to: false } });
    assert.deepEqual(data.lastChange, { at: RUN_AT.toISOString(), fields: changes });
  });

  test("without a page only the address may change, and the page error is kept", () => {
    const { data, changes } = plan(stored({ price: null }), { page: null, url: `${URL}?new`, pageError: "HTTP 500" });
    assert.deepEqual(changes, { url: { from: URL, to: `${URL}?new` } });
    assert.equal(data.lastPageError, "HTTP 500");
    assert.deepEqual(plan(stored({ lastPageError: "HTTP 500" })).data, { lastPageError: null });
    assert.deepEqual(plan(stored({ lastPageError: "HTTP 500" }), { page: null }).data, {}, "an unread page clears nothing");
  });

  test("an unconfirmed retail price is not taken and the page counts as unread", () => {
    assert.deepEqual(plan(stored(), { page: pageOf({ price: 5 }), retailInvalid: true }).data, { lastPageAt: null });
  });

  test("a new cost is written without being an item change", () => {
    const result = plan(stored(), { cost: 650 });
    assert.deepEqual(result.data, { costPrice: 650, costChangedAt: RUN_AT });
    assert.equal(result.changed, false);
  });

  test("state follows a person's decision first, then the link, then the rules", () => {
    const person = { state: "ignored", ignoredBy: "person" };
    const rule = { state: "ignored", ignoredBy: "rule", lastChange: { ignoredReasons: EXCLUDED } };
    const cases = [
      [{ state: "new" }, {}, "new", null],
      [{ state: "new" }, { reasons: EXCLUDED }, "ignored", "rule"],
      [{ state: "new" }, { linked: true, reasons: EXCLUDED }, "linked", null],
      [{ state: "linked" }, {}, "new", null],
      [{ state: "drafted" }, { linked: true }, "drafted", null],
      [{ state: "drafted" }, { reasons: EXCLUDED }, "drafted", null],
      [person, { linked: true }, "ignored", "person"],
      [person, { reasons: EXCLUDED }, "ignored", "person"],
      [{ state: "ignored", ignoredBy: null }, {}, "ignored", "person"],
      [rule, {}, "new", null],
      [rule, { linked: true }, "linked", null],
      [rule, { reasons: EXCLUDED }, "ignored", "rule"],
      [{ state: "gone", stateBeforeGone: "drafted" }, { reasons: EXCLUDED }, "drafted", null],
      [{ state: "gone", stateBeforeGone: "ignored" }, { linked: true }, "ignored", "person"],
      [{ state: "gone", stateBeforeGone: "linked" }, {}, "new", null],
      [{ state: "gone", stateBeforeGone: null }, { reasons: EXCLUDED }, "ignored", "rule"],
    ];
    for (const [fields, options, state, ignoredBy] of cases) {
      const item = stored(fields);
      const result = plan(item, options);
      const label = JSON.stringify([fields, options]);
      assert.equal(result.state, state, label);
      assert.equal({ ignoredBy: item.ignoredBy, ...result.data }.ignoredBy, ignoredBy, label);
      assert.equal(result.returned, item.state === "gone", label);
      assert.equal({ stateBeforeGone: item.stateBeforeGone, ...result.data }.stateBeforeGone, null, label);
    }
  });

  test("the rules judge the item as it is after the change", () => {
    let judged;
    plan(stored(), {
      page: pageOf({ inStock: false, brand: null }),
      reasonsFor: (candidate) => {
        judged = candidate;
        return [];
      },
    });
    assert.deepEqual([judged.inStock, judged.brand], [false, "Hornet"]);
  });

  test("another reason to ignore an item is a change of its own", () => {
    const item = stored({ state: "ignored", ignoredBy: "rule", lastChange: { ignoredReasons: EXCLUDED } });
    assert.deepEqual(plan(item, { reasons: EXCLUDED }).data, {});
    const reasons = [{ code: "out-of-stock", value: null }];
    const result = plan(item, { reasons });
    assert.deepEqual(result.data, { lastChange: { at: RUN_AT.toISOString(), fields: {}, ignoredReasons: reasons } });
    assert.deepEqual([result.changed, result.stateChanged], [true, false]);
  });

  test("an item is reported new once, and moves to the watch that lists it", () => {
    const first = plan(stored({ state: "ignored", ignoredBy: "rule", reportedNewAt: null }));
    assert.equal(first.reportNew, true);
    assert.equal(first.data.reportedNewAt, RUN_AT);
    assert.equal(plan(stored({ state: "ignored", ignoredBy: "rule" })).reportNew, false);
    assert.deepEqual(plan(stored(), { owner: { id: 11, documentId: "watch11" } }).data, { watch: "watch11" });
  });
});
