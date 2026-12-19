import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import { createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";
import { BASE, createSite, fakeAdapter } from "./support/supplier-site.mjs";

const require = createRequire(import.meta.url);
const { floorPrice, marginAt, minMarginOf, soldPrice } = require("../src/supplier-watch/margin.js");
const { marginPercent } = require("../src/order-report/model.js");
const { diffProduct } = require("../src/supplier-watch/diff.js");
const { valveExemptProducts, visibleProducts } = require("../src/supplier-watch/apply.js");
const { LIST_CAP } = require("../src/supplier-watch/report.js");
const { formatMcpRunReport } = require("../src/supplier-watch/mcp-report.js");
const { withoutCosts } = require("../src/supplier-watch/mcp-tools.js");
const { cleanMinMargin } = require("../src/api/supplier-watch-settings/utils/document-middleware.js");
const { runSupplier } = require("../src/supplier-watch/run.js");
const { linkProductToSupplierItem } = require("../src/supplier-watch/link.js");
const { setOwnStock } = require("../src/supplier-watch/own-stock.js");
const { setPriceRule } = require("../src/supplier-watch/price-rule-store.js");
const { SUPPLIER_ITEM_UID, SUPPLIER_PRICE_RULE_UID, SUPPLIER_UID, SUPPLIER_WATCH_SETTINGS_UID, SUPPLIER_WATCH_UID } = require("../src/supplier-watch/content-types.js");

const DAY = 24 * 60 * 60 * 1000;

describe("minimum margin math", () => {
  test("the sold price and margin match the order report for any discount", () => {
    for (const price of [0, 1, 99, 100, 377.5, 480, 1390, 2999.99]) {
      for (const discount of [0, 1, 7, 10, 15, 33, 50]) {
        for (const cost of [0, 50, 378, 1000]) {
          const expected = marginPercent({ price, discount, purchasePrice: cost });
          assert.equal(marginAt(price, discount, cost), expected, JSON.stringify({ price, discount, cost }));
        }
      }
    }
    assert.equal(soldPrice(1390, 10), 1251);
  });

  const cases = [
    { title: "a Storm promo cost", cost: 378, discount: 0, minMargin: 20, expected: 480 },
    { title: "the regular cost after the promo", cost: 420, discount: 0, minMargin: 20, expected: 530 },
    { title: "an exact multiple of 10 is kept", cost: 80, discount: 0, minMargin: 20, expected: 100 },
    { title: "a sold price under 100 rounds up to 5", cost: 60, discount: 0, minMargin: 20, expected: 75 },
    { title: "just under 100 rounds up to 5", cost: 79, discount: 0, minMargin: 20, expected: 100 },
    { title: "our discount lowers the sold price, so the list price goes up", cost: 1000, discount: 10, minMargin: 20, expected: 1390 },
    { title: "a discount with the floored sold price", cost: 60, discount: 15, minMargin: 20, expected: 90 },
    { title: "another margin", cost: 400, discount: 0, minMargin: 25, expected: 540 },
    { title: "no cost", cost: null, discount: 0, minMargin: 20, expected: null },
    { title: "a zero cost", cost: 0, discount: 0, minMargin: 20, expected: null },
    { title: "a full discount leaves nothing to sell for", cost: 100, discount: 100, minMargin: 20, expected: null },
    { title: "the floor is off", cost: 100, discount: 0, minMargin: null, expected: null },
  ];
  for (const { title, expected, ...input } of cases) {
    test(`floor: ${title}`, () => {
      const price = floorPrice(input);
      assert.equal(price, expected);
      if (price === null) return;
      const step = input.cost / (1 - input.minMargin / 100) < 100 ? 5 : 10;
      assert.equal(price % step, 0);
      assert.ok(marginAt(price, input.discount, input.cost) >= input.minMargin);
      assert.ok(marginAt(price - step, input.discount, input.cost) < input.minMargin, "one step lower misses the margin");
    });
  }

  test("a floor above the largest storable price is refused", () => {
    assert.equal(floorPrice({ cost: 90_000_000, discount: 0, minMargin: 20 }), null);
  });

  test("the setting is rounded before its bounds are checked", () => {
    assert.throws(() => cleanMinMargin(99.996), /minMarginPercent/);
    assert.equal(cleanMinMargin(0.004), null, "rounds to 0, which is off");
    assert.equal(cleanMinMargin("20.555"), 20.56);
    assert.equal(cleanMinMargin(0), null);
  });

  test("the setting is off unless it is above 0 and below 100", () => {
    assert.deepEqual(
      [null, undefined, "", 0, -5, 100, 150, "x", 20, "20.5", 99.99].map((value) => minMarginOf({ minMarginPercent: value })),
      [null, null, null, null, null, null, null, null, 20, 20.5, 99.99]
    );
    assert.equal(minMarginOf(null), null);
  });
});

const item = (fields = {}) => ({ id: 1, documentId: "item-1", name: "Hornet", url: "https://s.test/1/", price: 450, costPrice: 378, inStock: true, options: [], state: "linked", ...fields });
const supplier = { documentId: "storm", name: "Storm", priority: 1, id: 1 };
const link = (fields = {}, linkFields = {}) => ({ item: item(fields), option: null, supplier, fresh: true, own: true, staleReason: null, ...linkFields });
const row = (fields = {}) => ({ price: 450, numberOf: 10, discount: "0", purchasePrice: 378, ...fields });
const markup = (fields = {}) => ({ documentId: "rule-1", target: "product", targetDocumentId: "p1", kind: "markup", markupPercent: 10, markupAmount: null, fixedPrice: null, rounding: "up10", ...fields });
const diff = ({ rows = [row()], links = [link()], priceRule = null, minMargin = 20 } = {}) => diffProduct({ documentId: "p1", rows, priceRule }, links, { minMargin });
const brief = (change) => [change.field, change.from, change.to, change.reason];

describe("diffProduct with a minimum margin", () => {
  test("a supplier price under the margin is raised to the floor", () => {
    const { changes, warnings } = diff();
    assert.deepEqual(changes.map(brief), [["price", 450, 480, "min-margin"]]);
    assert.deepEqual(warnings, []);
    const [change] = changes;
    assert.deepEqual(
      [change.targetPrice, change.supplierPrice, change.priceRule, change.cost, change.minMarginPercent, change.marginPercent],
      [450, 450, null, 378, 20, 21.3]
    );
  });

  test("a price that already has the margin follows the supplier as before", () => {
    assert.deepEqual(diff({ links: [link({ price: 600 })] }).changes.map(brief), [["price", 450, 600, "price-changed"]]);
    assert.deepEqual(diff({ rows: [row({ price: 480 })] }).changes, [], "a product already at the floor stays");
  });

  test("the floor is off without the setting", () => {
    assert.deepEqual(diff({ minMargin: null }).changes, []);
  });

  test("a markup rule price under the margin is raised, and the change keeps the rule", () => {
    const { changes } = diff({ links: [link({ price: 400 })], priceRule: markup({ markupPercent: 5 }) });
    assert.deepEqual(changes.map(brief), [["price", 450, 480, "min-margin"]]);
    assert.deepEqual([changes[0].targetPrice, changes[0].priceRule.kind], [420, "markup"]);
  });

  test("our discount is taken into account", () => {
    const { changes } = diff({ rows: [row({ price: 480, discount: "10" })] });
    assert.deepEqual(changes.map(brief), [["price", 480, 530, "min-margin"]]);
  });

  test("an unreachable floor warns and leaves the supplier price unapplied", () => {
    const { changes, warnings } = diff({ rows: [row({ price: 480, discount: "100" })] });
    assert.deepEqual(changes, []);
    assert.deepEqual(warnings.map(({ code }) => code), ["min-margin-unreachable"]);
  });

  test("without a supplier cost the product's purchase price is the cost, and it is kept", () => {
    const { changes } = diff({ links: [link({ costPrice: null })], rows: [row({ purchasePrice: "400.00" })] });
    assert.deepEqual(changes.map(brief), [["price", 450, 500, "min-margin"]]);
    assert.equal(changes[0].cost, 400);
    assert.deepEqual(diff({ links: [link({ costPrice: null })], rows: [row({ purchasePrice: null })] }).changes, [], "no cost at all, no floor");
  });

  test("the supplier cost becomes our purchase price on every row", () => {
    const { changes } = diff({ links: [link({ price: 600, costPrice: 420 })], rows: [row({ price: 600 }), row({ price: 600, purchasePrice: null })] });
    assert.deepEqual(changes.map(brief), [["purchasePrice", 378, 420, "supplier-cost"]]);
    assert.deepEqual(diff({ links: [link({ price: 600 })], rows: [row({ price: 600, purchasePrice: "378.00" })] }).changes, []);
  });

  test("a supplier cost at or above its retail price is written and sets the floor", () => {
    for (const [costPrice, floor] of [[450, 570], [600, 750]]) {
      const { changes, warnings } = diff({ links: [link({ costPrice })], rows: [row({ purchasePrice: 300 })] });
      assert.deepEqual(changes.map(brief), [["price", 450, floor, "min-margin"], ["purchasePrice", 300, costPrice, "supplier-cost"]]);
      assert.deepEqual(warnings, []);
    }
    const off = diff({ links: [link({ costPrice: 450 })], minMargin: null });
    assert.deepEqual(off.changes.map(brief), [["purchasePrice", 378, 450, "supplier-cost"]]);
    assert.deepEqual(off.warnings, []);
  });

  test("a purchase price at or above retail sets the floor for markup and fixed prices", () => {
    for (const [purchasePrice, floor] of [[450, 570], [600, 750]]) {
      const links = [link({ costPrice: null })];
      const rows = [row({ price: 495, purchasePrice })];
      const markedUp = diff({ rows, links, priceRule: markup({ rounding: "whole" }) });
      assert.deepEqual(markedUp.changes.map(brief), [["price", 495, floor, "min-margin"]]);
      assert.deepEqual(markedUp.warnings, []);
      const fixed = diff({ rows, links, priceRule: markup({ kind: "fixed", fixedPrice: 495, markupPercent: null }) });
      assert.deepEqual(fixed.changes.map(brief), [["price", 495, floor, "min-margin"]]);
      assert.equal(fixed.changes[0].cost, purchasePrice);
      assert.deepEqual(fixed.warnings, []);
    }
  });

  test("a floor raise carries the later of the item change and the cost change", () => {
    const at = (fields) => diff({ links: [link(fields)] }).changes[0].sourceChangedAt;
    assert.equal(at({ lastChangeAt: "2026-12-01T00:00:00.000Z", costChangedAt: "2026-12-12T03:00:00.000Z" }), "2026-12-12T03:00:00.000Z");
    assert.equal(at({ lastChangeAt: "2026-12-05T00:00:00.000Z", costChangedAt: "2026-12-01T00:00:00.000Z" }), "2026-12-05T00:00:00.000Z");
    assert.equal(at({ lastChangeAt: "2026-12-05T00:00:00.000Z", costChangedAt: null }), "2026-12-05T00:00:00.000Z");
  });

  test("a stale better-ranked supplier holds both the floor and the cost back", () => {
    const stale = { ...link({ documentId: "item-0", id: 0, price: 300, costPrice: 100 }, { own: false, fresh: false, staleReason: "full-run-too-old" }), supplier: { documentId: "other", name: "Other", priority: 0, id: 2 } };
    const { changes } = diff({ links: [stale, link({ costPrice: 420 })] });
    assert.deepEqual(changes, []);
  });

  test("an unreachable target held by a stale supplier reports only the stale price source", () => {
    const stale = link({ documentId: "item-0" }, {
      own: false, fresh: false, staleReason: "full-run-too-old", supplier: { documentId: "other", name: "Other", priority: 0, id: 2 },
    });
    const { changes, warnings } = diff({ rows: [row({ price: 480, discount: "100" })], links: [stale, link()] });
    assert.deepEqual(changes, []);
    assert.deepEqual(warnings.map(({ code, held }) => [code, held]), [["other-supplier-stale", { stock: false, price: true }]]);
  });
});

describe("the safety valve with a minimum margin", () => {
  const since = "2026-12-10T03:00:00.000Z";
  const storm = { documentId: "storm", lastFullRunStatus: "ok", lastFullRunAt: since };
  const change = (fields = {}) => ({
    productDocumentId: "p1",
    field: "price",
    reason: "min-margin",
    priceRule: null,
    sourceChangedAt: "2026-12-01T00:00:00.000Z",
    sources: [{ supplierDocumentId: "storm" }],
    ...fields,
  });
  const exempt = (changes, minMarginChangedAt) => [...valveExemptProducts(changes, { supplier: storm, minMarginChangedAt })];

  test("floor raises after the setting changed are exempt while the supplier data is settled", () => {
    assert.deepEqual(exempt([change()], "2026-12-11T00:00:00.000Z"), ["p1"]);
    assert.deepEqual(exempt([change()], "2026-12-09T00:00:00.000Z"), [], "an old setting counts");
    assert.deepEqual(exempt([change()], null), []);
    assert.deepEqual(exempt([change({ sourceChangedAt: "2026-12-10T05:00:00.000Z" })], "2026-12-11T00:00:00.000Z"), [], "new supplier data counts");
    assert.deepEqual(exempt([change({ sources: [{ supplierDocumentId: "other" }] })], "2026-12-11T00:00:00.000Z"), []);
    assert.deepEqual(exempt([change({ priceRule: { kind: "markup", valuesChangedAt: "2026-12-11T00:00:00.000Z" } })], null), ["p1"], "a new rule exempts like before");
  });

  test("a cost changed after the last full run is new supplier data under a new setting", () => {
    const [raise] = diffProduct(
      { documentId: "p1", rows: [row()], priceRule: null },
      [link({ lastChangeAt: "2026-12-01T00:00:00.000Z", costChangedAt: "2026-12-12T03:00:00.000Z" })],
      { minMargin: 20 }
    ).changes;
    assert.equal(raise.reason, "min-margin");
    assert.deepEqual(exempt([raise], "2026-12-11T00:00:00.000Z"), []);
    const [settled] = diffProduct(
      { documentId: "p1", rows: [row()], priceRule: null },
      [link({ lastChangeAt: "2026-12-01T00:00:00.000Z", costChangedAt: "2026-12-10T03:00:00.000Z" })],
      { minMargin: 20 }
    ).changes;
    assert.deepEqual(exempt([settled], "2026-12-11T00:00:00.000Z"), ["p1"], "a cost stored by the last full run is settled");
  });

  test("a purchase price alone is not a visible change and does not stop an exemption", () => {
    const cost = { productDocumentId: "p2", field: "purchasePrice", reason: "supplier-cost", sources: [{ supplierDocumentId: "storm" }] };
    assert.deepEqual([...visibleProducts([cost, change()])], ["p1"]);
    assert.deepEqual(exempt([cost, change(), { ...cost, productDocumentId: "p1" }], "2026-12-11T00:00:00.000Z"), ["p1"]);
  });

  test("a fixed-rule floor raise uses the same safety valve as other floor raises", () => {
    const changedAt = "2026-12-11T03:00:00.000Z";
    const fixed = change({ priceRule: { kind: "fixed" } });
    const newCost = { ...fixed, sourceChangedAt: "2026-12-12T03:00:00.000Z" };
    assert.deepEqual(exempt([newCost], changedAt), [], "new supplier cost counts even after a setting change");
    assert.deepEqual(exempt([fixed], null), [], "settled cost alone does not exempt a raise");
    assert.deepEqual(exempt([fixed], changedAt), ["p1"]);
    assert.deepEqual(exempt([{ ...fixed, priceRule: { kind: "fixed", valuesChangedAt: changedAt } }], null), ["p1"]);
    assert.deepEqual(exempt([{ ...newCost, reason: "price-rule" }], null), ["p1"], "plain fixed rule changes stay exempt");
  });
});

describe("the run report with a minimum margin", () => {
  const result = (fields, top = {}) => ({
    supplier: { name: "Storm" },
    mode: "apply",
    status: "ok",
    crawl: { status: "ok", missesCounted: true, watches: [] },
    apply: { changes: [], warnings: [], excluded: [], heldBack: [], ...fields },
    ...top,
  });
  const raised = {
    productDocumentId: "p1",
    productName: "Hornet",
    field: "price",
    from: 450,
    to: 480,
    reason: "min-margin",
    supplierPrice: 450,
    priceRule: null,
    targetPrice: 450,
    cost: 378,
    minMarginPercent: 20,
    marginPercent: 21.3,
    status: "applied",
    sources: [],
    linkCount: 1,
  };
  const cost = (productDocumentId, status = "applied") => ({ productDocumentId, field: "purchasePrice", from: 400, to: 378, reason: "supplier-cost", status, sources: [], linkCount: 1 });

  test("raised prices get their own section with plain price lines and the deciding supplier when needed", () => {
    const text = formatMcpRunReport(result({ changes: [raised, cost("p1"), cost("p2")] })).join("\n");
    assert.match(text, /\nЗакупку з цін постачальника оновлено в 2 товарів\n/);
    assert.match(text, /Піднято до мінімальної маржі \(1\):\n• Hornet: 450 → 480 грн$/m);
    assert.doesNotMatch(text, /Змінено ціни/);
    const markupRaise = {
      ...raised, status: "planned", priceRule: { kind: "markup" }, targetPrice: 420,
      linkCount: 2, sources: [{ supplierName: "Storm" }],
    };
    const planned = formatMcpRunReport(result({ changes: [markupRaise] }, { mode: "report" })).join("\n");
    assert.match(planned, /Ціни, які було б піднято до мінімальної маржі \(1\):\n• Hornet: 450 → 480 грн, за даними Storm$/m);
  });

  test("a purchase price update alone keeps the report quiet but counted", () => {
    assert.deepEqual(formatMcpRunReport(result({ changes: [cost("p1")] })), ["Storm: змін немає, переглянуто 0 товарів постачальника.", "Закупку з цін постачальника оновлено в 1 товарів"]);
  });

  test("an unwritten purchase price is named as such", () => {
    const text = formatMcpRunReport(result({ changes: [{ ...cost("p1", "skipped"), productName: "Hornet" }] })).join("\n");
    assert.match(text, /• закупка, Hornet: 400 → 378 грн — пропущено/);
  });

  test("every raise is listed, without the usual cap", () => {
    const many = Array.from({ length: LIST_CAP + 5 }, (_, index) => ({ ...raised, productDocumentId: `p${index}`, productName: `Hornet ${index}` }));
    const text = formatMcpRunReport(result({ changes: many })).join("\n");
    assert.match(text, new RegExp(`Піднято до мінімальної маржі \\(${many.length}\\)`));
    assert.match(text, new RegExp(`• Hornet ${many.length - 1}: 450 → 480`));
    assert.doesNotMatch(text, /і ще/);
  });

  test("purchase prices that move by more than 30% are listed", () => {
    const big = { ...cost("p1"), productName: "Hornet", from: 400, to: 200 };
    const text = formatMcpRunReport(result({ changes: [big, cost("p2")] })).join("\n");
    assert.match(text, /Закупка змінилася більш ніж на 30% \(1\):\n• Hornet: 400 → 200 грн/);
    assert.deepEqual(formatMcpRunReport(result({ changes: [{ ...big, from: null }] })).length, 2, "a first cost is only counted");
  });

  test("kept dealer costs are reported", () => {
    const text = formatMcpRunReport(result({}, { crawl: { status: "ok", missesCounted: true, watches: [], warnings: [{ code: "dealer-cost-missing", count: 3 }] } })).join("\n");
    assert.match(text, /• 3 прив'язаних товарів у наявності цього разу без дилерської ціни/);
  });

  test("an unreachable floor has a Ukrainian warning in Telegram", () => {
    const { changes, warnings } = diff({ rows: [row({ discount: "100" })], priceRule: markup({ kind: "fixed", fixedPrice: 450, markupPercent: null }) });
    const text = formatMcpRunReport(result({ changes, warnings })).join("\n");
    assert.match(text, /^• Hornet: не вдалося підняти ціну до мінімальної маржі — ціну не змінено, перевірте закупку$/m);
  });

  test("the MCP run result loses costs for a token that may not read purchase prices", () => {
    const fixed = { ...raised, priceRule: { kind: "fixed", fixedPrice: 450 } };
    const shown = withoutCosts(result({ changes: [fixed, cost("p1")] }, { crawl: { watches: [{ newItems: [{ name: "x", price: 500, costPrice: 400 }] }] } }));
    assert.deepEqual(shown.apply.changes.map((change) => [change.field, change.to, change.cost, change.marginPercent]), [["price", 480, undefined, undefined]]);
    assert.deepEqual(shown.crawl.watches[0].newItems[0], { name: "x", price: 500 });
    const text = formatMcpRunReport(withoutCosts(result({ changes: [fixed, cost("p1")] }))).join("\n");
    assert.match(text, /^• Hornet: 450 → 480 грн$/m);
    assert.doesNotMatch(text, /закупка|378/i);
  });
});

describe("the minimum margin on Strapi", { skip: SKIP_REASON }, () => {
  let app;
  let strapi;
  let fixtures;
  let site;
  let sequence = 0;
  let clock = Date.parse("2026-11-01T03:00:00.000Z");
  const now = () => new Date(clock);
  const refresh = async () => ({ ok: true, status: 200 });

  before(async () => {
    app = await startStrapi({ name: "supplier_watch_margin" });
    strapi = app.strapi;
    fixtures = createOrderFixtures(strapi);
    site = createSite();
  });

  after(() => app?.stop());

  const run = (supplier, options = {}) => {
    clock += DAY;
    return runSupplier({ strapi, supplier: supplier.documentId, now, deps: { fetchText: site.fetchText, adapter: fakeAdapter, refresh }, ...options });
  };

  const settings = () => strapi.db.query(SUPPLIER_WATCH_SETTINGS_UID).findOne({ select: ["id", "documentId", "minMarginPercent", "minMarginChangedAt"] });
  const writeSettings = async (data) => {
    const current = await settings();
    return current
      ? strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).update({ documentId: current.documentId, data })
      : strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).create({ data });
  };

  const createWatchedSupplier = async (items, fields = {}) => {
    sequence += 1;
    const path = `margin${sequence}/`;
    const supplier = await strapi.documents(SUPPLIER_UID).create({
      data: { name: `Margin ${sequence}`, baseUrl: BASE, adapter: "kalyanchik-opt", enabled: true, mode: "apply", maxChangeShare: 1, ...fields },
    });
    await strapi.documents(SUPPLIER_WATCH_UID).create({ data: { supplier: supplier.documentId, title: `M${sequence}`, listingUrl: `${BASE}${path}` } });
    const ids = Object.keys(items).map((id) => `m${sequence}-${id}`);
    for (const [index, fields] of Object.values(items).entries()) site.product(ids[index], { inStock: true, ...fields });
    site.listing(path, ids);
    assert.equal((await run(supplier)).status, "ok");
    return { supplier, ids };
  };

  const itemOf = (supplier, externalId) =>
    strapi.db.query(SUPPLIER_ITEM_UID).findOne({ where: { supplier: { documentId: supplier.documentId }, externalId } });
  const linkTo = async (product, supplier, externalId) =>
    linkProductToSupplierItem(strapi, { product: product.documentId, supplierItem: (await itemOf(supplier, externalId)).documentId });
  const rowsOf = (product) => fixtures.products().where("document_id", product.documentId).orderBy("id").select("price", "purchase_price");
  const prices = async (product) => (await rowsOf(product)).map((row) => Number(row.price));
  const costs = async (product) => (await rowsOf(product)).map((row) => (row.purchase_price === null ? null : Number(row.purchase_price)));
  const changesOf = (result, product) =>
    result.apply.changes.filter((change) => change.productDocumentId === product.documentId).map((change) => [change.field, change.to, change.reason, change.status]);
  const backdateSetting = async () => strapi.db.query(SUPPLIER_WATCH_SETTINGS_UID).updateMany({ where: {}, data: { minMarginChangedAt: new Date("2000-01-01T00:00:00Z") } });

  test("the setting takes a percent above 0 and below 100, 0 or null for off, and stamps its own changes", async () => {
    await writeSettings({ minMarginPercent: null });
    for (const value of [100, -1, "x"]) {
      await assert.rejects(writeSettings({ minMarginPercent: value }), /minMarginPercent must be a number above 0 and below 100/, String(value));
    }
    await writeSettings({ minMarginPercent: "20" });
    const first = await settings();
    assert.equal(Number(first.minMarginPercent), 20);
    assert.ok(first.minMarginChangedAt);
    await writeSettings({ minMarginPercent: 20, minMarginChangedAt: new Date("2001-01-01T00:00:00Z") });
    await writeSettings({ bannedBrands: [] });
    assert.equal(new Date((await settings()).minMarginChangedAt).getTime(), new Date(first.minMarginChangedAt).getTime(), "the same value and other fields keep the stamp");
    await writeSettings({ minMarginPercent: 0 });
    assert.equal((await settings()).minMarginPercent, null, "0 turns the floor off");
    assert.ok(new Date((await settings()).minMarginChangedAt) >= new Date(first.minMarginChangedAt));
  });

  test("the floor raises supplier and fixed prices, keeps own stock frozen and syncs costs", async () => {
    await writeSettings({ minMarginPercent: null });
    const { supplier, ids } = await createWatchedSupplier({ a: { price: 450, costPrice: 378 }, b: { price: 900, costPrice: 500 } }, { maxChangeShare: 0, minChangeFloor: 0 });
    const plain = await fixtures.createProduct({ name: "Margin plain", price: 450, stock: 10 });
    const discounted = await fixtures.createProduct({ name: "Margin discounted", price: 450, discount: 10, stock: 10 });
    const fixed = await fixtures.createProduct({ name: "Margin fixed", price: 450, stock: 10 });
    const own = await fixtures.createProduct({ name: "Margin own", price: 450, stock: 10 });
    const wide = await fixtures.createProduct({ name: "Margin wide", price: 900, stock: 10 });
    for (const product of [plain, discounted, fixed, own]) await linkTo(product, supplier, ids[0]);
    await linkTo(wide, supplier, ids[1]);
    await setPriceRule(strapi, { target: "product", documentId: fixed.documentId, rule: { kind: "fixed", fixedPrice: 450 } });
    await setOwnStock(strapi, { product: own.documentId, ownStock: true });

    const synced = await run(supplier);
    assert.equal(synced.status, "ok", JSON.stringify(synced.apply.blocked));
    assert.deepEqual(changesOf(synced, plain), [["purchasePrice", 378, "supplier-cost", "applied"]]);
    assert.deepEqual([synced.apply.changedProducts, synced.apply.written], [0, 4], "costs alone are private, the valve does not count them");
    assert.deepEqual(await costs(plain), [378, 378]);
    assert.deepEqual(await costs(own), [null, null]);
    assert.deepEqual(await prices(plain), [450, 450]);
    assert.match(formatMcpRunReport(synced).join("\n"), /Закупку з цін постачальника оновлено в 4 товарів/);

    await writeSettings({ minMarginPercent: 20 });
    const raised = await run(supplier);
    assert.equal(raised.status, "ok", JSON.stringify(raised.apply.blocked));
    assert.deepEqual([raised.apply.changedProducts, raised.apply.valveExemptProducts], [3, 3], "a new setting does not trip the valve");
    assert.deepEqual(changesOf(raised, plain), [["price", 480, "min-margin", "applied"]]);
    assert.deepEqual(changesOf(raised, discounted), [["price", 530, "min-margin", "applied"]]);
    assert.deepEqual(changesOf(raised, fixed), [["price", 480, "min-margin", "applied"]]);
    assert.deepEqual(changesOf(raised, own), []);
    assert.deepEqual(changesOf(raised, wide), []);
    assert.deepEqual(await prices(plain), [480, 480]);
    assert.deepEqual(await prices(discounted), [530, 530]);
    assert.deepEqual(await prices(fixed), [480, 480]);
    assert.deepEqual(await prices(own), [450, 450]);
    assert.deepEqual(raised.apply.warnings, []);
    const rule = await strapi.db.query(SUPPLIER_PRICE_RULE_UID).findOne({ where: { target: "product", targetDocumentId: fixed.documentId } });
    assert.equal(Number(rule.fixedPrice), 450);
    const text = formatMcpRunReport(raised).join("\n");
    assert.match(text, /Піднято до мінімальної маржі \(3\):\n• Margin plain: 450 → 480 грн$/m);
    assert.match(text, /^• Margin fixed: 450 → 480 грн$/m);
    const stored = await strapi.db.query(SUPPLIER_UID).findOne({ where: { documentId: supplier.documentId } });
    assert.deepEqual([stored.lastRunSummary.minMarginPriceChanges, stored.lastRunSummary.purchasePriceChanges], [3, 0]);

    const steady = await run(supplier);
    assert.deepEqual(steady.apply.changes, [], "the floor is recomputed every run and holds");

    await backdateSetting();
    site.product(ids[0], { costPrice: 460 });
    const costUp = await run(supplier);
    assert.equal(costUp.status, "blocked", "an old setting does not exempt a floor that moved with the cost");
    assert.deepEqual(await prices(plain), [480, 480]);

    await strapi.documents(SUPPLIER_UID).update({ documentId: supplier.documentId, data: { maxChangeShare: 1 } });
    const applied = await run(supplier);
    assert.deepEqual(changesOf(applied, plain), [["price", 580, "min-margin", "applied"], ["purchasePrice", 460, "supplier-cost", "applied"]]);

    site.product(ids[0], { costPrice: 300 });
    const back = await run(supplier);
    assert.deepEqual(changesOf(back, plain), [["price", 450, "price-changed", "applied"], ["purchasePrice", 300, "supplier-cost", "applied"]]);
    assert.deepEqual(changesOf(back, fixed), [["price", 450, "price-rule", "applied"], ["purchasePrice", 300, "supplier-cost", "applied"]]);
    assert.deepEqual(await prices(plain), [450, 450], "the price falls back once the cost allows it");

    await strapi.documents(SUPPLIER_UID).update({ documentId: supplier.documentId, data: { maxChangeShare: 0 } });
    await writeSettings({ minMarginPercent: 25 });
    site.product(ids[0], { costPrice: 420 });
    const newCost = await run(supplier);
    assert.equal(newCost.status, "blocked", "a cost read in the same run as a new setting is new supplier data");
    assert.equal(newCost.apply.valveExemptProducts, 0);
    assert.deepEqual(await prices(plain), [450, 450]);
    const item = await itemOf(supplier, ids[0]);
    assert.deepEqual([Number(item.costPrice), new Date(item.costChangedAt).getTime()], [420, Date.parse(newCost.startedAt)]);

    await writeSettings({ minMarginPercent: null });
  });

  test("a Storm run that could not confirm a stored dealer price uses our own purchase price", async () => {
    await writeSettings({ minMarginPercent: 20 });
    const { supplier, ids } = await createWatchedSupplier({ a: { price: 450, costPrice: 400 } }, { adapter: "stormhookah" });
    const product = await fixtures.createProduct({ name: "Storm missing dealer price", price: 450, stock: 10 });
    await fixtures.products().where("document_id", product.documentId).update({ purchase_price: 300 });
    await linkTo(product, supplier, ids[0]);
    site.product(ids[0], { costPrice: null });
    const adapter = {
      ...fakeAdapter,
      loadCosts: async () => ({ costs: null, warning: { code: "dealer-login-failed", message: "Dealer login failed" } }),
    };
    const result = await run(supplier, {
      deps: { fetchText: site.fetchText, sessionFetchText: site.fetchText, adapter, refresh },
    });

    assert.equal(result.status, "ok");
    assert.equal(result.crawl.watches[0].counts.costPricesRead, 0);
    assert.deepEqual(result.crawl.warnings.map((warning) => warning.code), ["dealer-login-failed"]);
    assert.equal(Number((await itemOf(supplier, ids[0])).costPrice), 400);
    assert.deepEqual(changesOf(result, product), []);
    assert.deepEqual(await costs(product), [300, 300]);
    assert.deepEqual(await prices(product), [450, 450]);
    await writeSettings({ minMarginPercent: null });
  });

  test("the first run applies the floor from the dealer cost as PostgreSQL stores it", async () => {
    await writeSettings({ minMarginPercent: 20 });
    const { supplier, ids } = await createWatchedSupplier({ a: { price: 540.01, costPrice: 432.006 } }, { adapter: "stormhookah" });
    const plain = await fixtures.createProduct({ name: "Cents supplier price", price: 540.01, stock: 10 });
    const fixed = await fixtures.createProduct({ name: "Cents fixed price", price: 540.01, stock: 10 });
    await setPriceRule(strapi, { target: "product", documentId: fixed.documentId, rule: { kind: "fixed", fixedPrice: 540.01 } });
    for (const product of [plain, fixed]) await linkTo(product, supplier, ids[0]);

    const result = await run(supplier);
    assert.equal(result.status, "ok");
    for (const product of [plain, fixed]) {
      assert.deepEqual(await costs(product), [432.01, 432.01]);
      assert.deepEqual(await prices(product), [550, 550]);
      assert.deepEqual(changesOf(result, product), [["price", 550, "min-margin", "applied"], ["purchasePrice", 432.01, "supplier-cost", "applied"]]);
      const priceChange = result.apply.changes.find((change) => change.productDocumentId === product.documentId && change.field === "price");
      assert.equal(priceChange.cost, 432.01);
    }
    assert.deepEqual((await run(supplier)).apply.changes, []);
    await writeSettings({ minMarginPercent: null });
  });

  test("a dealer cost crossing a half-cent is fresh data for the safety valve", async () => {
    await writeSettings({ minMarginPercent: null });
    const { supplier, ids: [id] } = await createWatchedSupplier({ a: { price: 540.01, costPrice: 432 } }, { adapter: "stormhookah", maxChangeShare: 0.3 });
    for (let index = 0; index < 16; index += 1) {
      const product = await fixtures.createProduct({ name: `Half-cent fixed ${index}`, price: 540.01, stock: 10 });
      await setPriceRule(strapi, { target: "product", documentId: product.documentId, rule: { kind: "fixed", fixedPrice: 540.01 } });
      await linkTo(product, supplier, id);
    }
    assert.equal((await run(supplier)).status, "ok");

    await writeSettings({ minMarginPercent: 20 });
    site.product(id, { costPrice: 432.005 });
    const result = await run(supplier);

    assert.equal(result.status, "blocked");
    assert.deepEqual([result.apply.blocked.changedProducts, result.apply.valveExemptProducts, result.apply.written], [16, 0, 0]);
    const item = await itemOf(supplier, id);
    assert.deepEqual([Number(item.costPrice), Date.parse(item.costChangedAt)], [432.01, Date.parse(result.startedAt)]);
    await writeSettings({ minMarginPercent: null });
  });

  test("a dealer cost rounding to zero does not replace the known cost when retail is missing", async () => {
    await writeSettings({ minMarginPercent: 20 });
    const { supplier, ids: [id] } = await createWatchedSupplier({ a: { price: null, costPrice: 450 } }, { adapter: "stormhookah" });
    const product = await fixtures.createProduct({ name: "Sub-cent dealer cost", price: 570, stock: 10 });
    await fixtures.products().where("document_id", product.documentId).update({ purchase_price: 450 });
    await setPriceRule(strapi, { target: "product", documentId: product.documentId, rule: { kind: "fixed", fixedPrice: 540 } });
    await linkTo(product, supplier, id);
    const before = await itemOf(supplier, id);
    site.product(id, { costPrice: 0.004 });

    const result = await run(supplier);

    assert.equal(result.status, "ok");
    assert.deepEqual(changesOf(result, product), []);
    assert.deepEqual(await costs(product), [450, 450]);
    assert.deepEqual(await prices(product), [570, 570]);
    assert.equal(result.crawl.watches[0].counts.costPricesRead, 0);
    const item = await itemOf(supplier, id);
    assert.deepEqual([item.price, Number(item.costPrice), item.costChangedAt], [null, 450, before.costChangedAt]);
    await writeSettings({ minMarginPercent: null });
  });

  test("a supplier without a cost keeps the purchase price and the floor uses it", async () => {
    await writeSettings({ minMarginPercent: 20 });
    const { supplier, ids } = await createWatchedSupplier({ a: { price: 450 } });
    const product = await fixtures.createProduct({ name: "Margin manual cost", price: 450, stock: 10 });
    await fixtures.products().where("document_id", product.documentId).update({ purchase_price: 600 });
    await linkTo(product, supplier, ids[0]);

    const result = await run(supplier);

    assert.deepEqual(changesOf(result, product), [["price", 750, "min-margin", "applied"]]);
    assert.deepEqual(await costs(product), [600, 600]);
    await writeSettings({ minMarginPercent: null });
  });
});
