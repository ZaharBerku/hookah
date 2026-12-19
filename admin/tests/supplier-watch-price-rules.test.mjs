import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import { PRODUCT_UID, createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";
import { BASE, createSite, fakeAdapter } from "./support/supplier-site.mjs";

const require = createRequire(import.meta.url);
const { PriceRuleRefusal, cleanRule, rulePrice, ruleKey, winningRule } = require("../src/supplier-watch/price-rules.js");
const { RESTOCK_QUANTITY, diffProduct } = require("../src/supplier-watch/diff.js");
const { crawlSupplier } = require("../src/supplier-watch/crawl.js");
const { runSupplier } = require("../src/supplier-watch/run.js");
const { applyChanges, planChanges } = require("../src/supplier-watch/apply.js");
const { loadSupplierWorkList } = require("../src/supplier-watch/work-list.js");
const { linkProductToSupplierItem } = require("../src/supplier-watch/link.js");
const { setOwnStock } = require("../src/supplier-watch/own-stock.js");
const { listPriceRules, priceRuleStatus, setPriceRule } = require("../src/supplier-watch/price-rule-store.js");
const { formatRunReport } = require("../src/supplier-watch/report.js");
const {
  BRAND_UID,
  SUPPLIER_ITEM_UID,
  SUPPLIER_PRICE_RULE_UID,
  SUPPLIER_UID,
  SUPPLIER_WATCH_SETTINGS_UID,
  SUPPLIER_WATCH_UID,
  TYPE_UID,
} = require("../src/supplier-watch/content-types.js");

const DAY = 24 * 60 * 60 * 1000;

const markup = (fields = {}) => ({
  documentId: "rule-1",
  target: "product",
  targetDocumentId: "product-1",
  kind: "markup",
  markupPercent: null,
  markupAmount: null,
  fixedPrice: null,
  rounding: "whole",
  ...fields,
});
const fixed = (price, fields = {}) => markup({ kind: "fixed", fixedPrice: price, ...fields });

describe("rulePrice", () => {
  const cases = [
    ["a percent markup rounds to whole hryvnias", markup({ markupPercent: 10 }), 402, 442],
    ["a fixed amount is added after the percent", markup({ markupPercent: 10, markupAmount: 15 }), 402, 457],
    ["an amount alone", markup({ markupAmount: 48 }), 402, 450],
    ["a negative percent lowers the price", markup({ markupPercent: -5 }), 400, 380],
    ["whole rounds half up", markup({ markupPercent: 12.5 }), 100.4, 113],
    ["none keeps kopecks", markup({ markupPercent: 10, rounding: "none" }), 402, 442.2],
    ["up5 rounds up to a multiple of 5", markup({ markupPercent: 10, rounding: "up5" }), 402, 445],
    ["up5 keeps an exact multiple despite float noise", markup({ markupPercent: 10, rounding: "up5" }), 400, 440],
    ["up10 rounds up to a multiple of 10", markup({ markupPercent: 10, rounding: "up10" }), 402, 450],
    ["a missing rounding means whole", markup({ markupPercent: 10, rounding: null }), 402, 442],
    ["a decimal supplier price read as a string", markup({ markupAmount: 10 }), "402.00", 412],
    ["no supplier price gives no markup price", markup({ markupPercent: 10 }), null, null],
    ["a markup that leaves nothing positive gives no price", markup({ markupAmount: -500 }), 402, null],
    ["a fixed price ignores the supplier", fixed(450), 402, 450],
    ["a fixed price needs no supplier price", fixed(450), null, 450],
    ["a fixed price is never rounded", fixed(449.99, { rounding: "up10" }), 402, 449.99],
    ["a price too large for the price column gives none", markup({ markupPercent: 1000 }), 50_000_000, null],
  ];
  for (const [title, rule, supplierPrice, expected] of cases) {
    test(title, () => assert.equal(rulePrice(rule, supplierPrice), expected));
  }
});

describe("winningRule", () => {
  const rules = new Map(
    [
      markup({ documentId: "p", target: "product", targetDocumentId: "product-1", markupPercent: 1 }),
      markup({ documentId: "b", target: "brand", targetDocumentId: "brand-1", markupPercent: 2 }),
      markup({ documentId: "t", target: "type", targetDocumentId: "type-1", markupPercent: 3 }),
    ].map((rule) => [ruleKey(rule.target, rule.targetDocumentId), rule])
  );

  test("the product rule beats the brand and type rules", () => {
    assert.equal(winningRule(rules, { product: "product-1", brand: "brand-1", type: "type-1" }).documentId, "p");
  });
  test("the brand rule beats the type rule", () => {
    assert.equal(winningRule(rules, { product: "product-2", brand: "brand-1", type: "type-1" }).documentId, "b");
  });
  test("the type rule applies when nothing closer has one", () => {
    assert.equal(winningRule(rules, { product: "product-2", brand: "brand-2", type: "type-1" }).documentId, "t");
  });
  test("no rule for the product, its brand or its type", () => {
    assert.equal(winningRule(rules, { product: "product-2", brand: null, type: "type-2" }), null);
  });
  test("a documentId only matches its own target", () => {
    assert.equal(winningRule(rules, { product: "brand-1", brand: null, type: null }), null);
  });
});

describe("cleanRule", () => {
  const refuse = (message) => {
    throw new PriceRuleRefusal(message);
  };
  const clean = (input) => cleanRule(input, refuse);

  test("a markup keeps its percent, amount and rounding and drops a fixed price", () => {
    assert.deepEqual(clean({ kind: "markup", markupPercent: "10", markupAmount: 5, fixedPrice: 300, rounding: "up5" }), {
      kind: "markup",
      markupPercent: 10,
      markupAmount: 5,
      fixedPrice: null,
      rounding: "up5",
    });
  });
  test("a markup rounds to whole hryvnias by default", () => {
    assert.deepEqual(clean({ kind: "markup", markupPercent: 10 }), {
      kind: "markup",
      markupPercent: 10,
      markupAmount: null,
      fixedPrice: null,
      rounding: "whole",
    });
  });
  test("a percent and an amount are kept to two decimals like the database keeps them", () => {
    assert.deepEqual(clean({ kind: "markup", markupPercent: 12.345, markupAmount: 0.005 }), {
      kind: "markup",
      markupPercent: 12.35,
      markupAmount: 0.01,
      fixedPrice: null,
      rounding: "whole",
    });
  });
  test("a fixed price drops the markup fields", () => {
    assert.deepEqual(clean({ kind: "fixed", fixedPrice: 450, markupPercent: 10 }), {
      kind: "fixed",
      markupPercent: null,
      markupAmount: null,
      fixedPrice: 450,
      rounding: "whole",
    });
  });
  const refusals = [
    [{ kind: "discount", markupPercent: 1 }, /kind must be "markup" or "fixed"/],
    [{ kind: "markup" }, /needs markupPercent, markupAmount or both/],
    [{ kind: "markup", markupPercent: -100 }, /markupPercent must be a number above -100 and at most 1000/],
    [{ kind: "markup", markupPercent: 1001 }, /markupPercent must be a number above -100 and at most 1000/],
    [{ kind: "markup", markupPercent: "ten" }, /markupPercent must be a number/],
    [{ kind: "markup", markupAmount: Number.NaN }, /markupAmount must be a number/],
    [{ kind: "fixed" }, /fixedPrice must be a positive number/],
    [{ kind: "fixed", fixedPrice: 0 }, /fixedPrice must be a positive number/],
    [{ kind: "markup", markupPercent: 1, rounding: "up3" }, /rounding must be one of none, whole, up5, up10/],
    [{ kind: "markup", markupAmount: 1_000_001 }, /markupAmount must be between -1000000 and 1000000/],
    [{ kind: "markup", markupAmount: -1_000_001 }, /markupAmount must be between -1000000 and 1000000/],
    [{ kind: "fixed", fixedPrice: 1_000_001 }, /fixedPrice must be a positive number of hryvnias up to 1000000/],
  ];
  for (const [input, pattern] of refusals) {
    test(`refuses ${JSON.stringify(input)}`, () => assert.throws(() => clean(input), pattern));
  }
});

const supplierItem = (fields = {}) => ({
  id: 1,
  documentId: "item-1",
  name: "Wing",
  url: "https://supplier.test/1/",
  price: 402,
  inStock: true,
  options: [],
  state: "linked",
  ...fields,
});
const row = (fields = {}) => ({ price: 402, numberOf: 10, ...fields });
const link = (item, fields = {}) => ({ item, option: null, supplier: null, fresh: true, own: true, staleReason: null, ...fields });
const brief = ({ field, from, to, reason, supplierPrice, priceRule }) => ({ field, from, to, reason, supplierPrice, rule: priceRule?.documentId });
const diffWith = (priceRule, item, rows, links = [link(item)]) => diffProduct({ documentId: "product-1", rows, priceRule }, links);

describe("diffProduct with a price rule", () => {
  test("a markup prices the product from the supplier price", () => {
    const { changes, warnings } = diffWith(markup({ markupPercent: 10 }), supplierItem(), [row(), row()]);
    assert.deepEqual(changes.map(brief), [{ field: "price", from: 402, to: 442, reason: "price-rule", supplierPrice: 402, rule: "rule-1" }]);
    assert.deepEqual(changes[0].priceRule, {
      documentId: "rule-1",
      target: "product",
      targetDocumentId: "product-1",
      targetName: null,
      kind: "markup",
      markupPercent: 10,
      markupAmount: null,
      fixedPrice: null,
      rounding: "whole",
      valuesChangedAt: null,
    });
    assert.deepEqual(warnings, []);
  });

  test("a product already at the marked-up price is left alone", () => {
    assert.deepEqual(diffWith(markup({ markupPercent: 10 }), supplierItem(), [row({ price: 442 })]).changes, []);
  });

  test("a new supplier price is marked up again", () => {
    const { changes } = diffWith(markup({ markupPercent: 10 }), supplierItem({ price: 420 }), [row({ price: 442 })]);
    assert.deepEqual(changes.map(brief), [{ field: "price", from: 442, to: 462, reason: "price-rule", supplierPrice: 420, rule: "rule-1" }]);
  });

  test("a fixed price holds while the supplier price moves and the stock still follows the supplier", () => {
    const { changes } = diffWith(fixed(450), supplierItem({ price: 410, inStock: false }), [row({ price: 450, numberOf: 4 })]);
    assert.deepEqual(changes.map(brief), [
      { field: "numberOf", from: 4, to: 0, reason: "supplier-out-of-stock", supplierPrice: undefined, rule: undefined },
    ]);
  });

  test("a fixed price is set even when no supplier shows a price", () => {
    const { changes, warnings } = diffWith(fixed(450), supplierItem({ price: null }), [row({ price: 402, numberOf: 0 })]);
    assert.deepEqual(changes.map(brief), [
      { field: "price", from: 402, to: 450, reason: "price-rule", supplierPrice: null, rule: "rule-1" },
      { field: "numberOf", from: 0, to: RESTOCK_QUANTITY, reason: "supplier-in-stock", supplierPrice: undefined, rule: undefined },
    ]);
    assert.deepEqual(warnings, [], "a missing supplier price does not matter to a fixed price");
  });

  test("a fixed price is not held back by a stale better-ranked supplier", () => {
    const stale = link(supplierItem({ id: 2, documentId: "item-2", price: 300 }), {
      own: false,
      fresh: false,
      staleReason: "full-run-too-old",
      supplier: { id: 1, documentId: "s-1", name: "First", priority: 1 },
    });
    const own = link(supplierItem(), { supplier: { id: 2, documentId: "s-2", name: "Second", priority: 2 } });
    const { changes } = diffWith(fixed(450), own.item, [row()], [stale, own]);
    assert.deepEqual(changes.map(brief), [{ field: "price", from: 402, to: 450, reason: "price-rule", supplierPrice: 402, rule: "rule-1" }]);
  });

  test("a markup is held back by a stale better-ranked supplier like the supplier price", () => {
    const stale = link(supplierItem({ id: 2, documentId: "item-2", price: 300 }), {
      own: false,
      fresh: false,
      staleReason: "full-run-too-old",
      supplier: { id: 1, documentId: "s-1", name: "First", priority: 1 },
    });
    const own = link(supplierItem({ price: 500 }), { supplier: { id: 2, documentId: "s-2", name: "Second", priority: 2 } });
    const { changes, warnings } = diffWith(markup({ markupPercent: 10 }), own.item, [row()], [stale, own]);
    assert.deepEqual(changes, []);
    assert.deepEqual(warnings.map((warning) => warning.code), ["other-supplier-stale"]);
  });

  test("a markup follows the best-ranked in-stock supplier", () => {
    const first = link(supplierItem({ id: 2, documentId: "item-2", price: 380 }), {
      own: false,
      supplier: { id: 1, documentId: "s-1", name: "First", priority: 1 },
    });
    const own = link(supplierItem({ price: 402 }), { supplier: { id: 2, documentId: "s-2", name: "Second", priority: 2 } });
    const { changes } = diffWith(markup({ markupAmount: 20 }), own.item, [row()], [first, own]);
    assert.deepEqual(changes.map(brief), [{ field: "price", from: 402, to: 400, reason: "price-rule", supplierPrice: 380, rule: "rule-1" }]);
    assert.equal(changes[0].supplierItemDocumentId, "item-2");
  });

  test("a markup without a supplier price warns like today", () => {
    const { changes, warnings } = diffWith(markup({ markupPercent: 10 }), supplierItem({ price: null }), [row()]);
    assert.deepEqual(changes, []);
    assert.deepEqual(warnings.map((warning) => warning.code), ["price-missing"]);
  });

  test("a markup that leaves no positive price keeps the price and warns", () => {
    const { changes, warnings } = diffWith(markup({ markupAmount: -500 }), supplierItem(), [row()]);
    assert.deepEqual(changes, []);
    assert.deepEqual(
      warnings.map(({ code, supplierPrice, priceRule }) => ({ code, supplierPrice, rule: priceRule.documentId })),
      [{ code: "price-rule-invalid", supplierPrice: 402, rule: "rule-1" }]
    );
  });

  test("a colour variant follows the model price through the rule", () => {
    const item = supplierItem({ options: [{ name: "Чорний", id: "1" }] });
    const { changes } = diffWith(markup({ markupPercent: 10 }), item, [row()], [link(item, { option: "Червоний" })]);
    assert.deepEqual(
      changes.map(brief),
      [
        { field: "price", from: 402, to: 442, reason: "price-rule", supplierPrice: 402, rule: "rule-1" },
        { field: "numberOf", from: 10, to: 0, reason: "option-not-listed", supplierPrice: undefined, rule: undefined },
      ]
    );
  });

  test("without a rule the price change is the supplier price as before", () => {
    const { changes } = diffWith(null, supplierItem({ price: 420 }), [row()]);
    assert.deepEqual(changes.map(brief), [{ field: "price", from: 402, to: 420, reason: "price-changed", supplierPrice: undefined, rule: undefined }]);
  });
});

describe("the run report with price rules", () => {
  const ruleChange = (fields) => ({
    productDocumentId: "p1",
    productName: "Powder",
    field: "price",
    from: 402,
    to: 450,
    reason: "price-rule",
    supplierPrice: 402,
    priceRule: fixed(450),
    status: "planned",
    sources: [],
    linkCount: 1,
    ...fields,
  });
  const result = (fields) => ({
    supplier: { name: "Kalyanchik" },
    mode: "report",
    status: "ok",
    crawl: { status: "ok", missesCounted: true, watches: [] },
    apply: { changes: [], warnings: [], excluded: [], heldBack: [], ruleProducts: 2, ...fields },
  });

  test("a report run lists rule prices it would set, with the rule", () => {
    const text = formatRunReport(
      result({
        changes: [
          ruleChange({}),
          ruleChange({ productName: "Bowl", from: 500, to: 380, supplierPrice: 400, priceRule: markup({ markupPercent: -5, markupAmount: -0.5, rounding: "none" }) }),
        ],
      })
    ).join("\n");
    assert.match(text, /\n2 товарів з власним правилом ціни\n/);
    assert.match(text, /Ціни за правилами, які було б змінено \(2\):\n• Powder: 402 → 450 грн \(фіксована ціна\)\n• Bowl: 500 → 380 грн \(постачальник 400 грн, -5%, -0.50 грн, з копійками\)/);
    assert.doesNotMatch(text, /Ціни, які було б змінено/);
  });

  test("a rule that leaves no positive price is warned about", () => {
    const warning = { productDocumentId: "p1", productName: "Powder", code: "price-rule-invalid", supplierPrice: 402, priceRule: markup({ markupAmount: -500 }) };
    const text = formatRunReport(result({ warnings: [warning] })).join("\n");
    assert.match(text, /• Powder: правило ціни \(постачальник 402 грн, -500 грн\) дає ціну не більшу за нуль або завелику, тож ціну не змінено; виправте правило/);
  });

  test("a blocked run says how many rule-only changes it left out", () => {
    const blocked = { code: "max-change-share", changedProducts: 4, linkedProducts: 10, maxChangeShare: 0.3, allowedChanges: 3, minChangeFloor: 0, valveExemptProducts: 6 };
    const text = formatRunReport({ ...result({ blocked }), mode: "apply", status: "blocked", reason: { code: "max-change-share" } }).join("\n");
    assert.match(text, /змінилось би 4 з 10 прив'язаних товарів, ліміт 3 \(30%, але не менше 0\); ще 6 змінюються лише через нові правила ціни чи мінімальну маржу, їх не враховано/);
  });
});

describe("price rules on Strapi", { skip: SKIP_REASON }, () => {
  let app;
  let strapi;
  let fixtures;
  let site;
  let sequence = 0;
  let clock = Date.parse("2026-11-01T03:00:00.000Z");
  const now = () => new Date(clock);
  const refresh = async () => ({ ok: true, status: 200 });

  before(async () => {
    app = await startStrapi({ name: "supplier_watch_price_rules" });
    strapi = app.strapi;
    fixtures = createOrderFixtures(strapi);
    site = createSite();
  });

  after(() => app?.stop());

  const run = (supplier, options = {}) => {
    clock += DAY;
    return runSupplier({ strapi, supplier: supplier.documentId, now, deps: { fetchText: site.fetchText, adapter: fakeAdapter, refresh }, ...options });
  };

  const createWatchedSupplier = async (externalIds, fields = {}, price = 2000) => {
    sequence += 1;
    const path = `rule${sequence}/`;
    const supplier = await strapi.documents(SUPPLIER_UID).create({
      data: { name: `Rule ${sequence}`, baseUrl: BASE, adapter: "kalyanchik-opt", enabled: true, mode: "apply", maxChangeShare: 1, ...fields },
    });
    await strapi.documents(SUPPLIER_WATCH_UID).create({ data: { supplier: supplier.documentId, title: `R${sequence}`, listingUrl: `${BASE}${path}` } });
    const ids = externalIds.map((id) => `r${sequence}-${id}`);
    for (const id of ids) site.product(id, { price, inStock: true });
    site.listing(path, ids);
    assert.equal((await run(supplier)).status, "ok");
    return { supplier, ids };
  };

  const itemOf = (supplier, externalId) =>
    strapi.db.query(SUPPLIER_ITEM_UID).findOne({ where: { supplier: { documentId: supplier.documentId }, externalId } });
  const linkTo = async (product, supplier, externalId) =>
    linkProductToSupplierItem(strapi, { product: product.documentId, supplierItem: (await itemOf(supplier, externalId)).documentId });

  const rowsOf = (product) => fixtures.products().where("document_id", product.documentId).orderBy("id").select("price", "number_of");
  const stocks = async (product) => (await rowsOf(product)).map((row) => Number(row.number_of));
  const prices = async (product) => (await rowsOf(product)).map((row) => Number(row.price));
  const changesOf = (result, product) =>
    result.apply.changes.filter((change) => change.productDocumentId === product.documentId).map((change) => [change.field, change.to, change.status]);

  const createBrand = async (name) => strapi.documents(BRAND_UID).create({ data: { name, slug: `${name.toLowerCase().replace(/\W+/g, "-")}-${randomUUID().slice(0, 6)}` }, status: "published" });
  const createType = async (name) => strapi.documents(TYPE_UID).create({ locale: "uk", data: { name, slug: `${name.toLowerCase().replace(/\W+/g, "-")}-${randomUUID().slice(0, 6)}` }, status: "published" });
  const productOf = async ({ name, price = 2000, stock = 10, brand = null, type = null }) => {
    const product = await fixtures.createProduct({ name, price, stock });
    if (brand || type) {
      await strapi.documents(PRODUCT_UID).update({
        documentId: product.documentId,
        locale: "uk",
        data: { ...(brand ? { brand: brand.documentId } : {}), ...(type ? { type: type.documentId } : {}) },
        status: "published",
      });
    }
    return product;
  };
  const backdate = (status) =>
    strapi.db
      .connection("supplier_price_rules")
      .where("document_id", status.rule.documentId)
      .update({ updated_at: new Date("2000-01-01T00:00:00Z"), values_changed_at: new Date("2000-01-01T00:00:00Z") });

  test("a product rule marks up the supplier price while its twin without a rule follows the supplier", async () => {
    const { supplier, ids } = await createWatchedSupplier(["a"]);
    const ruled = await productOf({ name: "Ruled", price: 1500, stock: 0 });
    const twin = await productOf({ name: "Ruled twin", price: 1500, stock: 0 });
    await linkTo(ruled, supplier, ids[0]);
    await linkTo(twin, supplier, ids[0]);
    const set = await setPriceRule(strapi, { target: "product", documentId: ruled.documentId, rule: { kind: "markup", markupPercent: 10, rounding: "up10" }, note: " Наша ціна " });
    assert.deepEqual([set.changed, set.targetName, set.note, set.rule.kind, set.rule.markupPercent, set.rule.rounding], [true, "Ruled", "Наша ціна", "markup", 10, "up10"]);

    const result = await run(supplier);

    assert.equal(result.status, "ok");
    assert.deepEqual(changesOf(result, ruled), [["price", 2200, "applied"], ["numberOf", 10, "applied"]]);
    assert.deepEqual(changesOf(result, twin), [["price", 2000, "applied"], ["numberOf", 10, "applied"]]);
    assert.deepEqual(await prices(ruled), [2200, 2200]);
    assert.deepEqual(await stocks(ruled), [10, 10]);
    assert.deepEqual(await prices(twin), [2000, 2000]);
    const ruleChange = result.apply.changes.find((change) => change.productDocumentId === ruled.documentId && change.field === "price");
    assert.deepEqual([ruleChange.reason, ruleChange.supplierPrice, ruleChange.priceRule.target], ["price-rule", 2000, "product"]);
    assert.equal(result.apply.ruleProducts, 1);
    const text = formatRunReport(result).join("\n");
    assert.match(text, /\n1 товарів з власним правилом ціни\n/);
    assert.match(text, /Змінено ціни за правилами \(1\):\n• Ruled: 1500 → 2200 грн \(постачальник 2000 грн, \+10%, вгору до 10 грн\)/);
    assert.match(text, /Змінено ціни \(1\):\n• Ruled twin: 1500 → 2000 грн/);
    const stored = await strapi.db.query(SUPPLIER_UID).findOne({ where: { documentId: supplier.documentId } });
    assert.deepEqual([stored.lastRunSummary.ruleProducts, stored.lastRunSummary.rulePriceChanges, stored.lastRunSummary.priceChanges], [1, 1, 2]);

    const quiet = await run(supplier);
    assert.deepEqual(quiet.apply.changes, []);
    assert.deepEqual(formatRunReport(quiet), [`${supplier.name}: змін немає, переглянуто 1 товарів постачальника.`, "1 товарів з власним правилом ціни"]);

    const cleared = await setPriceRule(strapi, { target: "product", documentId: ruled.documentId, rule: null });
    assert.deepEqual([cleared.changed, cleared.rule], [true, null]);
    assert.deepEqual(await prices(ruled), [2200, 2200], "clearing writes nothing by itself");
    const back = await run(supplier);
    assert.deepEqual(changesOf(back, ruled), [["price", 2000, "applied"]]);
  });

  test("own stock beats a product rule, which beats a brand rule, which beats a type rule", async () => {
    const { supplier, ids } = await createWatchedSupplier(["a"]);
    const brand = await createBrand(`Rule brand ${sequence}`);
    const plainBrand = await createBrand(`Plain brand ${sequence}`);
    const type = await createType(`Rule type ${sequence}`);
    const own = await productOf({ name: "Prec own", brand, type });
    const product = await productOf({ name: "Prec product", brand, type });
    const byBrand = await productOf({ name: "Prec brand", brand, type });
    const byType = await productOf({ name: "Prec type", brand: plainBrand, type });
    const none = await productOf({ name: "Prec none", price: 1900 });
    for (const entry of [own, product, byBrand, byType, none]) await linkTo(entry, supplier, ids[0]);
    await setOwnStock(strapi, { product: own.documentId, ownStock: true });
    await setPriceRule(strapi, { target: "product", documentId: own.documentId, rule: { kind: "fixed", fixedPrice: 111 } });
    await setPriceRule(strapi, { target: "product", documentId: product.documentId, rule: { kind: "fixed", fixedPrice: 999 } });
    const brandRule = await setPriceRule(strapi, { target: "brand", documentId: brand.documentId, rule: { kind: "markup", markupAmount: 100 } });
    assert.equal(brandRule.targetName, brand.name);
    await setPriceRule(strapi, { target: "type", documentId: type.documentId, rule: { kind: "markup", markupPercent: -10 } });

    const result = await run(supplier);

    assert.equal(result.status, "ok");
    assert.deepEqual(changesOf(result, own), []);
    assert.deepEqual(await prices(own), [2000, 2000]);
    assert.deepEqual(changesOf(result, product), [["price", 999, "applied"]]);
    assert.deepEqual(changesOf(result, byBrand), [["price", 2100, "applied"]]);
    assert.deepEqual(changesOf(result, byType), [["price", 1800, "applied"]]);
    assert.deepEqual(changesOf(result, none), [["price", 2000, "applied"]]);
    assert.deepEqual([result.apply.linkedProducts, result.apply.ownStockProducts, result.apply.ruleProducts], [4, 1, 3]);

    const status = await priceRuleStatus(strapi, { target: "product", documentId: byBrand.documentId });
    assert.deepEqual([status.rule, status.inherited.target, status.inherited.targetDocumentId, status.effective.target], [null, "brand", brand.documentId, "brand"]);
    const listed = await listPriceRules(strapi, { target: "brand" });
    assert.ok(listed.some((rule) => rule.targetDocumentId === brand.documentId && rule.markupAmount === 100));
  });

  test("a fixed price holds while the supplier price moves, and the stock still follows the supplier", async () => {
    const { supplier, ids } = await createWatchedSupplier(["a"], {}, 402);
    const product = await productOf({ name: "Fixed powder", price: 450, stock: 5 });
    await linkTo(product, supplier, ids[0]);
    await setPriceRule(strapi, { target: "product", documentId: product.documentId, rule: { kind: "fixed", fixedPrice: 450 } });

    site.product(ids[0], { price: 410, inStock: true });
    const moved = await run(supplier);
    assert.deepEqual(changesOf(moved, product), []);
    site.product(ids[0], { price: 415, inStock: false });
    const out = await run(supplier);
    assert.deepEqual(changesOf(out, product), [["numberOf", 0, "applied"]]);
    assert.deepEqual(await prices(product), [450, 450]);
    site.product(ids[0], { price: 415, inStock: true });
    const back = await run(supplier);
    assert.deepEqual(changesOf(back, product), [["numberOf", 10, "applied"]]);
    assert.deepEqual(await prices(product), [450, 450]);
  });

  test("a rule changed since the last full run does not trip the safety valve, a supplier price change still does", async () => {
    const { supplier, ids } = await createWatchedSupplier(["a", "b", "c"], { maxChangeShare: 0, minChangeFloor: 0 });
    const brand = await createBrand(`Valve brand ${sequence}`);
    const products = [];
    for (const [index, id] of ids.entries()) {
      const product = await productOf({ name: `Valve rule ${index}`, brand });
      await linkTo(product, supplier, id);
      products.push(product);
    }
    assert.deepEqual((await run(supplier)).apply.changes, []);
    const rule = await setPriceRule(strapi, { target: "brand", documentId: brand.documentId, rule: { kind: "markup", markupPercent: 10 } });

    const ruled = await run(supplier);

    assert.equal(ruled.status, "ok", JSON.stringify(ruled.apply.blocked));
    assert.deepEqual([ruled.apply.changedProducts, ruled.apply.valveExemptProducts], [3, 3]);
    for (const product of products) assert.deepEqual(await prices(product), [2200, 2200]);

    site.product(ids[0], { price: 3000, inStock: true });
    const moved = await run(supplier);
    assert.equal(moved.status, "blocked", "a supplier price that changed in this run counts, rule or not");
    assert.deepEqual([moved.apply.changedProducts, moved.apply.valveExemptProducts], [1, 0]);
    assert.match(formatRunReport(moved).join("\n"), /змінилось би 1 з 3 прив'язаних товарів, ліміт 0/);

    await setPriceRule(strapi, { target: "brand", documentId: brand.documentId, rule: { kind: "markup", markupPercent: 20 } });
    const afterBlock = await run(supplier);
    assert.equal(afterBlock.status, "blocked", "after a blocked run nothing is exempt, so the blocked price cannot slip through with a rule edit");
    assert.deepEqual([afterBlock.apply.changedProducts, afterBlock.apply.valveExemptProducts], [3, 0]);
    assert.deepEqual(await prices(products[0]), [2200, 2200]);

    await strapi.documents(SUPPLIER_UID).update({ documentId: supplier.documentId, data: { maxChangeShare: 1 } });
    assert.equal((await run(supplier)).status, "ok");
    assert.deepEqual(await prices(products[0]), [3600, 3600]);
    assert.deepEqual(await prices(products[1]), [2400, 2400]);
    await strapi.documents(SUPPLIER_UID).update({ documentId: supplier.documentId, data: { maxChangeShare: 0 } });

    await backdate(rule);
    await fixtures.products().where("document_id", products[1].documentId).update({ price: 1000 });
    const handEdited = await run(supplier);
    assert.equal(handEdited.status, "blocked", "an old markup rule correcting a hand-edited price counts like the supplier price would");
    assert.deepEqual([handEdited.apply.changedProducts, handEdited.apply.valveExemptProducts], [1, 0]);

    await strapi.documents(SUPPLIER_UID).update({ documentId: supplier.documentId, data: { maxChangeShare: 1 } });
    assert.equal((await run(supplier)).status, "ok");
    await strapi.documents(SUPPLIER_UID).update({ documentId: supplier.documentId, data: { maxChangeShare: 0 } });
    const fixedRule = await setPriceRule(strapi, { target: "product", documentId: products[2].documentId, rule: { kind: "fixed", fixedPrice: 500 } });
    await backdate(fixedRule);
    const fixedRun = await run(supplier);
    assert.equal(fixedRun.status, "ok", "a fixed price never depends on supplier data, so it never counts");
    assert.deepEqual([fixedRun.apply.changedProducts, fixedRun.apply.valveExemptProducts], [1, 1]);
    assert.deepEqual(await prices(products[2]), [500, 500]);
  });

  test("another supplier's held-back price does not slip through the valve with a rule edit", async () => {
    const brand = await createBrand(`Multi brand ${sequence}`);
    const a = await createWatchedSupplier(["a"], { priority: 1, maxChangeShare: 0, minChangeFloor: 0 });
    const b = await createWatchedSupplier(["b"], { priority: 2, maxChangeShare: 0, minChangeFloor: 0 });
    const product = await productOf({ name: "Multi ruled", brand });
    await linkTo(product, a.supplier, a.ids[0]);
    await linkTo(product, b.supplier, b.ids[0]);
    assert.equal((await run(a.supplier)).status, "ok");
    assert.equal((await run(b.supplier)).status, "ok");

    site.product(a.ids[0], { price: 20000, inStock: true });
    const watchA = await strapi.db.query(SUPPLIER_WATCH_UID).findOne({ where: { supplier: { documentId: a.supplier.documentId } } });
    assert.equal((await run(a.supplier, { watchDocumentIds: [watchA.documentId] })).status, "blocked");
    await setPriceRule(strapi, { target: "brand", documentId: brand.documentId, rule: { kind: "markup", markupPercent: 10 } });

    const ruled = await run(b.supplier);

    assert.equal(ruled.status, "blocked", "the price comes from supplier A, so supplier B's run cannot vouch for it");
    assert.deepEqual([ruled.apply.changedProducts, ruled.apply.valveExemptProducts], [1, 0]);
    assert.deepEqual(await prices(product), [2000, 2000]);
  });

  test("a rule price taken from another supplier always counts, even when that item looks settled", async () => {
    const brand = await createBrand(`Other brand ${sequence}`);
    const a = await createWatchedSupplier(["a"], { priority: 1, maxChangeShare: 0, minChangeFloor: 0 });
    const b = await createWatchedSupplier(["b"], { priority: 2, maxChangeShare: 0, minChangeFloor: 0 });
    const product = await productOf({ name: "Other ruled", brand });
    await linkTo(product, a.supplier, a.ids[0]);
    assert.equal((await run(a.supplier)).status, "ok");
    site.product(a.ids[0], { price: 20000, inStock: true });
    const watchA = await strapi.db.query(SUPPLIER_WATCH_UID).findOne({ where: { supplier: { documentId: a.supplier.documentId } } });
    assert.equal((await run(a.supplier, { watchDocumentIds: [watchA.documentId] })).status, "blocked");
    assert.equal((await run(b.supplier)).status, "ok", "B's full run ends ok after A's item changed");
    await linkTo(product, b.supplier, b.ids[0]);
    await setPriceRule(strapi, { target: "brand", documentId: brand.documentId, rule: { kind: "markup", markupPercent: 10 } });

    const ruled = await run(b.supplier);

    assert.equal(ruled.status, "blocked");
    assert.deepEqual([ruled.apply.changedProducts, ruled.apply.valveExemptProducts], [1, 0]);
    assert.deepEqual(await prices(product), [2000, 2000]);
  });

  test("a supplier price read after the last full run is not exempt even when that run ended ok", async () => {
    const brand = await createBrand(`Report brand ${sequence}`);
    const { supplier, ids } = await createWatchedSupplier(["a", "b"], { maxChangeShare: 1, minChangeFloor: 0 });
    const product = await productOf({ name: "Report ruled", brand });
    const twin = await productOf({ name: "Report twin", brand });
    await linkTo(product, supplier, ids[0]);
    await linkTo(twin, supplier, ids[1]);
    assert.equal((await run(supplier)).status, "ok");

    site.product(ids[0], { price: 20000, inStock: true });
    const watch = await strapi.db.query(SUPPLIER_WATCH_UID).findOne({ where: { supplier: { documentId: supplier.documentId } } });
    assert.equal((await run(supplier, { watchDocumentIds: [watch.documentId], mode: "report" })).status, "ok");
    await strapi.documents(SUPPLIER_UID).update({ documentId: supplier.documentId, data: { maxChangeShare: 0 } });
    await setPriceRule(strapi, { target: "brand", documentId: brand.documentId, rule: { kind: "markup", markupPercent: 10 } });

    const ruled = await run(supplier);

    assert.equal(ruled.status, "blocked", "the 20000 was only seen by a report run, so no valve ever passed it");
    assert.deepEqual([ruled.apply.changedProducts, ruled.apply.valveExemptProducts], [2, 1]);
    assert.deepEqual(await prices(product), [2000, 2000]);
  });

  test("renaming the target of a rule neither exempts its changes nor retries its products", async () => {
    const { supplier, ids } = await createWatchedSupplier(["a"], { maxChangeShare: 0, minChangeFloor: 0 });
    const brand = await createBrand(`Renamed rule brand ${sequence}`);
    const product = await productOf({ name: "Rename ruled", brand, price: 2200 });
    await linkTo(product, supplier, ids[0]);
    const rule = await setPriceRule(strapi, { target: "brand", documentId: brand.documentId, rule: { kind: "markup", markupPercent: 10 } });
    await backdate(rule);
    assert.deepEqual((await run(supplier)).apply.changes, []);

    await fixtures.products().where("document_id", product.documentId).update({ price: 1000 });
    await strapi.documents(BRAND_UID).update({ documentId: brand.documentId, data: { name: `${brand.name} new` }, status: "published" });
    const handEdited = await run(supplier);
    assert.equal(handEdited.status, "blocked", "a rename is not a rule change");
    assert.equal(handEdited.apply.valveExemptProducts, 0);

    const runAt = new Date(clock);
    const workList = await loadSupplierWorkList({ strapi, supplier: supplier.documentId, runAt: new Date(runAt.getTime() - DAY), now: runAt });
    const watches = new Set((await strapi.db.query(SUPPLIER_WATCH_UID).findMany({ where: { supplier: { documentId: supplier.documentId } } })).map((watch) => watch.documentId));
    const plan = planChanges({ workList, watchDocumentIds: watches });
    const [planned] = plan.changes;
    assert.deepEqual([planned.field, planned.to], ["price", 2200]);
    await strapi.documents(BRAND_UID).update({ documentId: brand.documentId, data: { name: `${brand.name} again` }, status: "published" });
    const outcome = await applyChanges(strapi, plan, []);
    assert.equal(outcome.written, 1);
    assert.equal(planned.status, "applied", "the planned change itself was written, not a retry after product-changed");
  });

  test("setting the same percent twice changes nothing the second time", async () => {
    const brand = await createBrand(`Percent brand ${sequence}`);
    const first = await setPriceRule(strapi, { target: "brand", documentId: brand.documentId, rule: { kind: "markup", markupPercent: 12.345 } });
    const second = await setPriceRule(strapi, { target: "brand", documentId: brand.documentId, rule: { kind: "markup", markupPercent: 12.345 } });
    assert.deepEqual([first.rule.markupPercent, first.changed, second.changed], [12.35, true, false]);
    assert.equal(second.rule.valuesChangedAt, first.rule.valuesChangedAt);
  });

  test("a rule set while the run plans is used at write time", async () => {
    const { supplier, ids } = await createWatchedSupplier(["a"]);
    const product = await productOf({ name: "Ruled late", price: 1500, stock: 0 });
    await linkTo(product, supplier, ids[0]);
    const runAt = new Date(clock);
    const workList = await loadSupplierWorkList({ strapi, supplier: supplier.documentId, runAt: new Date(runAt.getTime() - DAY), now: runAt });
    const watches = new Set((await strapi.db.query(SUPPLIER_WATCH_UID).findMany({ where: { supplier: { documentId: supplier.documentId } } })).map((watch) => watch.documentId));
    const plan = planChanges({ workList, watchDocumentIds: watches });
    assert.deepEqual(plan.changes.map((change) => [change.field, change.to]), [["price", 2000], ["numberOf", 10]]);

    await setPriceRule(strapi, { target: "product", documentId: product.documentId, rule: { kind: "fixed", fixedPrice: 1777 } });
    const warnings = [];
    const outcome = await applyChanges(strapi, plan, warnings);

    assert.deepEqual([outcome.written, warnings], [1, []]);
    assert.deepEqual(plan.changes.map((change) => [change.field, change.to, change.status]), [["price", 1777, "applied"], ["numberOf", 10, "applied"]]);
    assert.deepEqual(await prices(product), [1777, 1777]);
    assert.deepEqual(await stocks(product), [10, 10]);
  });

  test("the retry batch counts against the valve together with prices already written", async (t) => {
    const { supplier, ids } = await createWatchedSupplier(["a"], { maxChangeShare: 0, minChangeFloor: 5 });
    const products = [];
    for (let index = 0; index < 6; index += 1) {
      const product = await productOf({ name: `Retry valve ${index}`, price: 1500 });
      await linkTo(product, supplier, ids[0]);
      products.push(product);
      if (index > 0) await setPriceRule(strapi, { documentId: product.documentId, rule: { kind: "fixed", fixedPrice: 1777 } });
    }
    const rules = strapi.db.query(SUPPLIER_PRICE_RULE_UID);
    const findMany = rules.findMany.bind(rules);
    let removed = 0;
    t.mock.method(rules, "findMany", async (...args) => {
      const found = await findMany(...args);
      if (removed === 0 && found.length === 5) {
        ({ count: removed } = await rules.deleteMany({ where: { id: { $in: found.map((rule) => rule.id) } } }));
      }
      return found;
    });

    const result = await run(supplier);

    assert.equal(removed, 5);
    assert.equal(result.status, "blocked");
    assert.equal(result.apply.blocked.code, "max-change-share");
    assert.deepEqual([result.apply.blocked.changedProducts, result.apply.blocked.allowedChanges, result.apply.written], [6, 5, 1]);
    assert.deepEqual(await prices(products[0]), [2000, 2000]);
    for (const product of products.slice(1)) {
      assert.deepEqual(changesOf(result, product), [["price", 2000, "skipped"]]);
      assert.deepEqual(await prices(product), [1500, 1500]);
    }
    assert.match(formatRunReport(result).join("\n"), /Записано зміни 1 товарів, решту зупинив запобіжник/);
  });

  test("counters follow the final changes after a concurrent rule removal makes the retry unnecessary", async (t) => {
    const { supplier, ids } = await createWatchedSupplier(["a"], { maxChangeShare: 0, minChangeFloor: 0 });
    const product = await productOf({ name: "Retry already settled", price: 2000 });
    await linkTo(product, supplier, ids[0]);
    await setPriceRule(strapi, { documentId: product.documentId, rule: { kind: "fixed", fixedPrice: 1777 } });
    const rules = strapi.db.query(SUPPLIER_PRICE_RULE_UID);
    const findMany = rules.findMany.bind(rules);
    let removed = 0;
    t.mock.method(rules, "findMany", async (...args) => {
      const found = await findMany(...args);
      if (removed === 0 && found.length === 1) {
        ({ count: removed } = await rules.deleteMany({ where: { id: found[0].id } }));
      }
      return found;
    });

    const result = await run(supplier);

    assert.equal(removed, 1);
    assert.equal(result.status, "ok");
    assert.deepEqual(result.apply.changes, []);
    assert.deepEqual([result.apply.changedProducts, result.apply.valveExemptProducts, result.apply.written, result.apply.ruleProducts], [0, 0, 0, 0]);
    const stored = await strapi.documents(SUPPLIER_UID).findOne({ documentId: supplier.documentId });
    assert.deepEqual([stored.lastRunSummary.changedProducts, stored.lastRunSummary.valveExemptProducts, stored.lastRunSummary.written, stored.lastRunSummary.ruleProducts], [0, 0, 0, 0]);
  });

  test("retrying after a fixed price meets the margin drops only its old warning", async () => {
    const settings = await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).create({ data: { minMarginPercent: 20 } });
    const { supplier, ids } = await createWatchedSupplier(["a"]);
    const product = await productOf({ name: "Fixed price increased" });
    const twin = await productOf({ name: "Fixed price kept", price: 2100 });
    for (const entry of [product, twin]) {
      await linkTo(entry, supplier, ids[0]);
      await setPriceRule(strapi, { target: "product", documentId: entry.documentId, rule: { kind: "fixed", fixedPrice: 2100 } });
    }
    const item = await itemOf(supplier, ids[0]);
    site.product(ids[0], { costPrice: 2000 });
    const crawled = await crawlSupplier({ strapi, supplier: supplier.documentId, now, fetchText: site.fetchText, adapter: fakeAdapter });
    const confirmedCosts = crawled.confirmedCosts;
    assert.equal(confirmedCosts.get(item.documentId)?.price, 2000);
    const runAt = new Date(clock);
    const workList = await loadSupplierWorkList({ strapi, supplier: supplier.documentId, runAt, now: runAt, confirmedCosts });
    const workListWarning = { productDocumentId: product.documentId, code: "work-list-warning" };
    workList.warnings.push(workListWarning);
    const watch = await strapi.db.query(SUPPLIER_WATCH_UID).findOne({ where: { supplier: { documentId: supplier.documentId } } });
    const plan = planChanges({ workList, watchDocumentIds: new Set([watch.documentId]) });
    const marginWarnings = plan.warnings.filter((warning) => warning.code === "min-margin-fixed");
    assert.deepEqual(new Set(marginWarnings.map((warning) => warning.productDocumentId)), new Set([product.documentId, twin.documentId]));
    assert.deepEqual(plan.changes.filter((change) => change.field === "price").map((change) => [change.productDocumentId, change.to]), [[product.documentId, 2100]]);

    await setPriceRule(strapi, { target: "product", documentId: product.documentId, rule: { kind: "fixed", fixedPrice: 2600 } });
    const { written, warnings } = await applyChanges(strapi, plan);

    assert.equal(written, 2);
    assert.deepEqual(await prices(product), [2600, 2600]);
    assert.deepEqual([...plan.warnings, ...warnings], [workListWarning, marginWarnings.find((warning) => warning.productDocumentId === twin.documentId)]);
    await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).delete({ documentId: settings.documentId });
  });

  test("a rule is one entry per target, names it, follows its renames and goes with it", async () => {
    const product = await productOf({ name: "Rule entry" });
    const brand = await createBrand(`Entry brand ${randomUUID().slice(0, 4)}`);
    await assert.rejects(setPriceRule(strapi, { target: "product", documentId: "missing", rule: { kind: "fixed", fixedPrice: 1 } }), /Product missing not found/);
    await assert.rejects(setPriceRule(strapi, { target: "shelf", documentId: product.documentId, rule: null }), /target must be one of product, brand, type/);
    await assert.rejects(setPriceRule(strapi, { target: "product", documentId: product.documentId, rule: { kind: "markup" } }), /needs markupPercent, markupAmount or both/);

    const created = await strapi.documents(SUPPLIER_PRICE_RULE_UID).create({
      data: { target: "brand", targetDocumentId: ` ${brand.documentId} `, kind: "markup", markupPercent: "7.5", note: "  " },
    });
    assert.deepEqual(
      [created.targetDocumentId, created.targetName, Number(created.markupPercent), created.rounding, created.note],
      [brand.documentId, brand.name, 7.5, "whole", null]
    );
    await assert.rejects(
      strapi.documents(SUPPLIER_PRICE_RULE_UID).create({ data: { target: "brand", targetDocumentId: brand.documentId, kind: "fixed", fixedPrice: 10 } }),
      /already has a price rule/
    );
    await assert.rejects(
      strapi.documents(SUPPLIER_PRICE_RULE_UID).create({ data: { target: "type", targetDocumentId: "missing", kind: "fixed", fixedPrice: 10 } }),
      /Type missing not found/
    );
    await assert.rejects(
      strapi.documents(SUPPLIER_PRICE_RULE_UID).update({ documentId: created.documentId, data: { kind: "fixed" } }),
      /fixedPrice must be a positive number/
    );
    await assert.rejects(strapi.documents(SUPPLIER_PRICE_RULE_UID).clone({ documentId: created.documentId, data: {} }), /already has a price rule/);
    const switched = await strapi.documents(SUPPLIER_PRICE_RULE_UID).update({ documentId: created.documentId, data: { kind: "fixed", fixedPrice: 300 } });
    assert.deepEqual([switched.kind, Number(switched.fixedPrice), switched.markupPercent], ["fixed", 300, null]);

    const again = await setPriceRule(strapi, { target: "product", documentId: product.documentId, rule: { kind: "fixed", fixedPrice: 450 } });
    const same = await setPriceRule(strapi, { target: "product", documentId: product.documentId, rule: { kind: "fixed", fixedPrice: 450 } });
    assert.deepEqual([again.changed, same.changed, same.note], [true, false, null]);

    await strapi.documents(PRODUCT_UID).update({ documentId: product.documentId, locale: "uk", data: { name: "Rule entry renamed" }, status: "published" });
    assert.equal((await priceRuleStatus(strapi, { target: "product", documentId: product.documentId })).targetName, "Rule entry renamed");
    await strapi.documents(BRAND_UID).update({ documentId: brand.documentId, data: { name: `${brand.name} renamed` }, status: "published" });
    assert.equal((await strapi.db.query(SUPPLIER_PRICE_RULE_UID).findOne({ where: { documentId: created.documentId } })).targetName, `${brand.name} renamed`);

    await assert.rejects(
      strapi.db.query(SUPPLIER_PRICE_RULE_UID).create({ data: { target: "brand", targetDocumentId: brand.documentId, kind: "markup", markupPercent: 1, rounding: "whole" } }),
      (error) => error.code === "23505",
      "the database itself keeps one rule per target"
    );

    await strapi.documents(PRODUCT_UID).delete({ documentId: product.documentId, locale: "*" });
    await strapi.documents(BRAND_UID).delete({ documentId: brand.documentId });
    assert.equal(await strapi.db.query(SUPPLIER_PRICE_RULE_UID).count({ where: { targetDocumentId: { $in: [product.documentId, brand.documentId] } } }), 0);
  });
});
