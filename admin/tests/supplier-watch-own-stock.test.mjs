import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import { PRODUCT_UID, createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";
import { BASE, createSite, fakeAdapter } from "./support/supplier-site.mjs";

const require = createRequire(import.meta.url);
const { runSupplier } = require("../src/supplier-watch/run.js");
const { applyChanges, planChanges } = require("../src/supplier-watch/apply.js");
const { loadSupplierWorkList } = require("../src/supplier-watch/work-list.js");
const { linkProductToSupplierItem } = require("../src/supplier-watch/link.js");
const { ownStockStatus, setOwnStock } = require("../src/supplier-watch/own-stock.js");
const { formatMcpRunReport } = require("../src/supplier-watch/mcp-report.js");
const { lockDocumentRows } = require("../src/api/product/utils/stock.js");
const {
  SUPPLIER_ITEM_UID,
  SUPPLIER_LINK_UID,
  SUPPLIER_OWN_STOCK_UID,
  SUPPLIER_UID,
  SUPPLIER_WATCH_UID,
} = require("../src/supplier-watch/content-types.js");

const DAY = 24 * 60 * 60 * 1000;

describe("own stock products on Strapi", { skip: SKIP_REASON }, () => {
  let app;
  let strapi;
  let fixtures;
  let site;
  let sequence = 0;
  let clock = Date.parse("2026-12-01T03:00:00.000Z");
  const now = () => new Date(clock);
  const refresh = async () => ({ ok: true, status: 200 });

  before(async () => {
    app = await startStrapi({ name: "supplier_watch_own_stock" });
    strapi = app.strapi;
    fixtures = createOrderFixtures(strapi);
    site = createSite();
  });

  after(() => app?.stop());

  const run = (supplier, options = {}) => {
    clock += DAY;
    return runSupplier({ strapi, supplier: supplier.documentId, now, deps: { fetchText: site.fetchText, adapter: fakeAdapter, refresh }, ...options });
  };

  // A supplier with its own listing of the given items, crawled once so the items exist.
  const createWatchedSupplier = async (externalIds, fields = {}) => {
    sequence += 1;
    const path = `own${sequence}/`;
    const supplier = await strapi.documents(SUPPLIER_UID).create({
      data: { name: `Own ${sequence}`, baseUrl: BASE, adapter: "kalyanchik-opt", enabled: true, mode: "apply", maxChangeShare: 1, ...fields },
    });
    await strapi.documents(SUPPLIER_WATCH_UID).create({ data: { supplier: supplier.documentId, title: `W${sequence}`, listingUrl: `${BASE}${path}` } });
    const ids = externalIds.map((id) => `${sequence}-${id}`);
    for (const id of ids) site.product(id, { price: 2000, inStock: true });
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
  const changedIds = (result) => [...new Set(result.apply.changes.map((change) => change.productDocumentId))];
  const mentions = (result, product) =>
    [...result.apply.changes, ...result.apply.warnings].filter((entry) => entry.productDocumentId === product.documentId);

  test("a marked product keeps its price and stock while its unmarked twin follows the supplier", async () => {
    const { supplier, ids } = await createWatchedSupplier(["a", "b"]);
    const marked = await fixtures.createProduct({ name: "Own marked", ruName: "Свой склад", stock: 0, price: 1500 });
    const twin = await fixtures.createProduct({ name: "Own twin", ruName: "Близнец", stock: 0, price: 1500 });
    await linkTo(marked, supplier, ids[0]);
    await linkTo(marked, supplier, ids[1]);
    await linkTo(twin, supplier, ids[0]);
    const mark = await setOwnStock(strapi, { product: marked.documentId, ownStock: true, note: " Привезли самі " });
    assert.deepEqual([mark.ownStock, mark.changed, mark.note, mark.productName, mark.links.length], [true, true, "Привезли самі", "Own marked", 2]);

    const result = await run(supplier);

    assert.equal(result.status, "ok");
    assert.deepEqual(changedIds(result), [twin.documentId]);
    assert.deepEqual(mentions(result, marked), []);
    assert.deepEqual(await stocks(marked), [0, 0, 0, 0]);
    assert.deepEqual(await prices(marked), [1500, 1500, 1500, 1500]);
    assert.deepEqual(await stocks(twin), [10, 10, 10, 10]);
    assert.deepEqual(await prices(twin), [2000, 2000, 2000, 2000]);
    assert.deepEqual([result.apply.linkedProducts, result.apply.ownStockProducts], [1, 1]);
    const text = formatMcpRunReport(result).join("\n");
    assert.match(text, /\n1 товарів на нашому складі — не перевіряються\n/);
    assert.doesNotMatch(text, /Own marked/);
    const stored = await strapi.db.query(SUPPLIER_UID).findOne({ where: { documentId: supplier.documentId } });
    assert.equal(stored.lastRunSummary.ownStockProducts, 1);

    site.product(ids[0], { inStock: false });
    site.product(ids[1], { inStock: false });
    const out = await run(supplier);
    assert.deepEqual(changedIds(out), [twin.documentId], "an out-of-stock supplier does not zero our own stock either");
    assert.deepEqual(await stocks(marked), [0, 0, 0, 0]);
    await fixtures.products().where("document_id", marked.documentId).update({ number_of: 7, stock_base: 7 });
    const quiet = await run(supplier);
    assert.deepEqual(quiet.apply.changes, []);
    assert.deepEqual(formatMcpRunReport(quiet), [`${supplier.name}: змін немає, переглянуто 2 товарів постачальника.`, "1 товарів на нашому складі — не перевіряються"]);
    assert.deepEqual(await stocks(marked), [7, 7, 7, 7]);

    const unmarked = await setOwnStock(strapi, { product: marked.documentId, ownStock: false });
    assert.deepEqual([unmarked.ownStock, unmarked.changed, unmarked.links.length], [false, true, 2]);
    assert.deepEqual(await stocks(marked), [7, 7, 7, 7], "unmarking writes nothing by itself");
    const back = await run(supplier);
    assert.deepEqual(
      back.apply.changes.filter((change) => change.productDocumentId === marked.documentId).map((change) => [change.field, change.to, change.status]),
      [
        ["price", 2000, "applied"],
        ["numberOf", 0, "applied"],
      ],
      "the next run controls it again"
    );
    assert.deepEqual([back.apply.linkedProducts, back.apply.ownStockProducts], [2, 0]);
    assert.doesNotMatch(formatMcpRunReport(back).join("\n"), /на нашому складі/);
  });

  test("the safety valve counts only the products the supplier controls", async () => {
    const { supplier, ids } = await createWatchedSupplier(["a", "b", "c", "d"], { maxChangeShare: 0.5, minChangeFloor: 0 });
    const controlled = [];
    for (const [index, id] of ids.entries()) {
      const product = await fixtures.createProduct({ name: `Valve ${index}`, stock: 0, price: 2000 });
      await linkTo(product, supplier, id);
      if (index < 2) controlled.push(product);
      else await setOwnStock(strapi, { product: product.documentId, ownStock: true });
    }

    const result = await run(supplier);

    assert.equal(result.status, "blocked", "2 changes of 2 controlled products exceed half of them; with the own stock counted they would not");
    assert.deepEqual([result.apply.linkedProducts, result.apply.ownStockProducts, result.apply.changedProducts], [2, 2, 2]);
    assert.equal(result.apply.blocked.allowedChanges, 1);
    for (const product of controlled) assert.deepEqual(await stocks(product), [0, 0]);
  });

  test("a product marked while the run plans is left alone at write time", async () => {
    const { supplier, ids } = await createWatchedSupplier(["a"]);
    const product = await fixtures.createProduct({ name: "Marked late", stock: 0, price: 2000 });
    await linkTo(product, supplier, ids[0]);
    const runAt = new Date(clock);
    const workList = await loadSupplierWorkList({ strapi, supplier: supplier.documentId, runAt: new Date(runAt.getTime() - DAY), now: runAt });
    const watches = new Set((await strapi.db.query(SUPPLIER_WATCH_UID).findMany({ where: { supplier: { documentId: supplier.documentId } } })).map((watch) => watch.documentId));
    const plan = planChanges({ workList, watchDocumentIds: watches });
    assert.deepEqual(changedIds({ apply: { changes: plan.changes } }), [product.documentId]);

    await setOwnStock(strapi, { product: product.documentId, ownStock: true });
    const warnings = [];
    const outcome = await applyChanges(strapi, plan, warnings);

    assert.deepEqual([outcome.written, plan.changes.length, warnings.length], [0, 0, 0]);
    assert.deepEqual(await stocks(product), [0, 0]);
  });

  test("a supplier item linked only to our own stock is never new and never named in the report", async () => {
    sequence += 1;
    const path = `fresh${sequence}/`;
    const supplier = await strapi.documents(SUPPLIER_UID).create({
      data: { name: `Fresh ${sequence}`, baseUrl: BASE, adapter: "kalyanchik-opt", enabled: true, mode: "apply", maxChangeShare: 1 },
    });
    await strapi.documents(SUPPLIER_WATCH_UID).create({ data: { supplier: supplier.documentId, title: "Fresh", listingUrl: `${BASE}${path}` } });
    const [ours, other] = [`${sequence}-ours`, `${sequence}-other`];
    site.product(ours, { price: 900 });
    site.product(other, { price: 950 });
    site.listing(path, [ours]);
    await run(supplier);
    const product = await fixtures.createProduct({ name: "Own model", stock: 3, price: 800 });
    await setOwnStock(strapi, { product: product.documentId, ownStock: true });
    const item = await itemOf(supplier, ours);
    await strapi.documents(SUPPLIER_LINK_UID).create({ data: { product: product.documentId, supplierItem: item.documentId } });
    assert.equal((await itemOf(supplier, ours)).state, "new", "a link made in the admin leaves the state to the next run");

    site.listing(path, [ours, other]);
    site.fail(`${BASE}${ours}_item/`);
    const result = await run(supplier);

    assert.equal((await itemOf(supplier, ours)).state, "linked");
    assert.equal((await itemOf(supplier, other)).state, "new");
    const offered = await strapi.db.query(SUPPLIER_ITEM_UID).findMany({ where: { supplier: { documentId: supplier.documentId }, state: "new" } });
    assert.deepEqual(offered.map((entry) => entry.externalId), [other]);
    assert.deepEqual(result.crawl.watches[0].newItems.map((entry) => entry.externalId), [other]);
    assert.deepEqual(result.crawl.watches[0].linkedItems, []);
    const text = formatMcpRunReport(result).join("\n");
    assert.doesNotMatch(text, /Own model|Кальян Hornet \d+-ours/, "neither the product nor its item is warned about");
    assert.deepEqual(await stocks(product), [3, 3]);
    site.heal(`${BASE}${ours}_item/`);
  });

  test("the mark is one entry per product, names the product, follows its renames and goes with it", async () => {
    const product = await fixtures.createProduct({ name: "Mark entry", ruName: "Отметка" });
    await assert.rejects(setOwnStock(strapi, { product: "missing", ownStock: true }), /Product missing not found/);
    await assert.rejects(setOwnStock(strapi, { product: product.documentId, ownStock: "yes" }), /ownStock must be true or false/);
    assert.deepEqual((await ownStockStatus(strapi, product.documentId)).ownStock, false);

    const created = await strapi.documents(SUPPLIER_OWN_STOCK_UID).create({ data: { product: ` ${product.documentId} `, note: "  " } });
    assert.deepEqual([created.product, created.productName, created.note], [product.documentId, "Mark entry", null]);
    await assert.rejects(
      strapi.documents(SUPPLIER_OWN_STOCK_UID).create({ data: { product: product.documentId } }),
      /already marked as our own stock/
    );
    await assert.rejects(strapi.documents(SUPPLIER_OWN_STOCK_UID).create({ data: { product: "missing" } }), /Product missing not found/);
    const again = await setOwnStock(strapi, { product: product.documentId, ownStock: true, note: "Склад на Подолі" });
    assert.deepEqual([again.changed, again.note], [false, "Склад на Подолі"]);

    await strapi.documents(PRODUCT_UID).update({ documentId: product.documentId, locale: "uk", data: { name: "Mark entry renamed" }, status: "published" });
    const renamed = await strapi.db.query(SUPPLIER_OWN_STOCK_UID).findOne({ where: { product: product.documentId } });
    assert.equal(renamed.productName, "Mark entry renamed");

    await strapi.documents(PRODUCT_UID).delete({ documentId: product.documentId, locale: "*" });
    assert.equal(await strapi.db.query(SUPPLIER_OWN_STOCK_UID).count({ where: { product: product.documentId } }), 0);
  });

  const isMarked = async (product) => (await strapi.db.query(SUPPLIER_OWN_STOCK_UID).count({ where: { product: product.documentId } })) > 0;

  // Holds the product's rows locked like a supplier write until release() commits.
  const holds = [];
  const holdRows = async (product) => {
    const trx = await strapi.db.connection.transaction();
    await lockDocumentRows(strapi, trx, product.documentId);
    const hold = { release: async () => (trx.isCompleted() ? undefined : trx.commit()) };
    holds.push(hold);
    return hold;
  };

  const settledWithin = async (promise, ms) => {
    let settled = false;
    promise.then(
      () => (settled = true),
      () => (settled = true)
    );
    await new Promise((resolve) => setTimeout(resolve, ms));
    return settled;
  };

  test("marking and unmarking wait for a supplier write that holds the product rows", async (t) => {
    t.after(async () => {
      for (const hold of holds) await hold.release();
    });
    const product = await fixtures.createProduct({ name: "Locked mark", ruName: "Блокировка" });

    let hold = await holdRows(product);
    const marking = setOwnStock(strapi, { product: product.documentId, ownStock: true });
    assert.equal(await settledWithin(marking, 300), false, "the mark waits for the row locks");
    assert.equal(await isMarked(product), false);
    await hold.release();
    assert.equal((await marking).changed, true);

    hold = await holdRows(product);
    const unmarking = setOwnStock(strapi, { product: product.documentId, ownStock: false });
    assert.equal(await settledWithin(unmarking, 300), false);
    assert.equal(await isMarked(product), true);
    await hold.release();
    assert.equal((await unmarking).changed, true);

    hold = await holdRows(product);
    const direct = strapi.documents(SUPPLIER_OWN_STOCK_UID).create({ data: { product: product.documentId } });
    assert.equal(await settledWithin(direct, 300), false, "a mark written in the admin waits too");
    await hold.release();
    const created = await direct;
    hold = await holdRows(product);
    const removed = strapi.documents(SUPPLIER_OWN_STOCK_UID).delete({ documentId: created.documentId });
    assert.equal(await settledWithin(removed, 300), false);
    await hold.release();
    await removed;
    assert.equal(await isMarked(product), false);
  });

  test("identical marks sent at once both succeed and only one changes anything", async () => {
    const product = await fixtures.createProduct({ name: "Twice marked" });
    const results = await Promise.all([
      setOwnStock(strapi, { product: product.documentId, ownStock: true, note: "Склад" }),
      setOwnStock(strapi, { product: product.documentId, ownStock: true, note: "Склад" }),
    ]);
    assert.deepEqual(results.map((result) => result.changed).sort(), [false, true]);
    assert.deepEqual(results.map((result) => [result.ownStock, result.note]), [[true, "Склад"], [true, "Склад"]]);
    assert.equal(await strapi.db.query(SUPPLIER_OWN_STOCK_UID).count({ where: { product: product.documentId } }), 1);
  });

  test("a product marked after a product-changed skip loses its retry", async () => {
    const { supplier, ids } = await createWatchedSupplier(["a"]);
    const product = await fixtures.createProduct({ name: "Marked before retry", stock: 0, price: 2000 });
    await linkTo(product, supplier, ids[0]);
    const runAt = new Date(clock);
    const workList = await loadSupplierWorkList({ strapi, supplier: supplier.documentId, runAt: new Date(runAt.getTime() - DAY), now: runAt });
    const watches = new Set((await strapi.db.query(SUPPLIER_WATCH_UID).findMany({ where: { supplier: { documentId: supplier.documentId } } })).map((watch) => watch.documentId));
    const plan = planChanges({ workList, watchDocumentIds: watches });
    assert.deepEqual(changedIds({ apply: { changes: plan.changes } }), [product.documentId]);
    await fixtures.products().where("document_id", product.documentId).update({ number_of: 3, stock_base: 3 });

    const original = strapi.db.transaction;
    let first = true;
    strapi.db.transaction = async function (...args) {
      const result = await original.apply(this, args);
      if (first) {
        first = false;
        assert.deepEqual(result, { status: "skipped", code: "product-changed" });
        await setOwnStock(strapi, { product: product.documentId, ownStock: true });
      }
      return result;
    };
    const warnings = [];
    let outcome;
    try {
      outcome = await applyChanges(strapi, plan, warnings);
    } finally {
      delete strapi.db.transaction;
    }

    assert.equal(first, false);
    assert.deepEqual([outcome.written, plan.changes.length, warnings], [0, 0, []]);
    assert.deepEqual(await stocks(product), [3, 3]);
  });

  test("a marked product linked to two suppliers is left alone by either of them", async () => {
    const first = await createWatchedSupplier(["a"]);
    const second = await createWatchedSupplier(["a"]);
    const product = await fixtures.createProduct({ name: "Two suppliers", stock: 0, price: 1500 });
    const twin = await fixtures.createProduct({ name: "Two suppliers twin", stock: 0, price: 1500 });
    await linkTo(product, first.supplier, first.ids[0]);
    await linkTo(product, second.supplier, second.ids[0]);
    await linkTo(twin, second.supplier, second.ids[0]);
    await setOwnStock(strapi, { product: product.documentId, ownStock: true });

    const result = await run(second.supplier);

    assert.equal(result.status, "ok");
    assert.deepEqual(changedIds(result), [twin.documentId]);
    assert.deepEqual(mentions(result, product), []);
    assert.deepEqual([result.apply.linkedProducts, result.apply.ownStockProducts], [1, 1]);
    assert.deepEqual(await stocks(product), [0, 0]);
    assert.deepEqual(await prices(product), [1500, 1500]);
    const again = await run(first.supplier);
    assert.deepEqual(mentions(again, product), []);
    assert.deepEqual(await stocks(product), [0, 0]);
  });

  test("a mark moved to another product in the admin follows it, and a copy of a mark is refused", async () => {
    const from = await fixtures.createProduct({ name: "Mark from" });
    const to = await fixtures.createProduct({ name: "Mark to", ruName: "Куда" });
    const taken = await fixtures.createProduct({ name: "Mark taken" });
    const mark = await strapi.documents(SUPPLIER_OWN_STOCK_UID).create({ data: { product: from.documentId, note: "Перенос" } });
    await setOwnStock(strapi, { product: taken.documentId, ownStock: true });

    const moved = await strapi.documents(SUPPLIER_OWN_STOCK_UID).update({ documentId: mark.documentId, data: { product: to.documentId } });

    assert.deepEqual([moved.product, moved.productName, moved.note], [to.documentId, "Mark to", "Перенос"]);
    assert.deepEqual([await isMarked(from), await isMarked(to)], [false, true]);
    await assert.rejects(
      strapi.documents(SUPPLIER_OWN_STOCK_UID).update({ documentId: mark.documentId, data: { product: taken.documentId } }),
      /already marked as our own stock/
    );
    await assert.rejects(
      strapi.documents(SUPPLIER_OWN_STOCK_UID).update({ documentId: mark.documentId, data: { note: 5 } }),
      /note must be a string or null/
    );
    await assert.rejects(strapi.documents(SUPPLIER_OWN_STOCK_UID).clone({ documentId: mark.documentId, data: {} }), /already marked as our own stock/);
    assert.equal(await strapi.db.query(SUPPLIER_OWN_STOCK_UID).count({ where: { product: to.documentId } }), 1);
  });

  test("the mark's product name follows unpublishing and locale deletion, and goes with the last locale", async () => {
    const product = await fixtures.createProduct({ name: "Locale mark", ruName: "Локаль" });
    await setOwnStock(strapi, { product: product.documentId, ownStock: true });
    const nameOfMark = async () => (await strapi.db.query(SUPPLIER_OWN_STOCK_UID).findOne({ where: { product: product.documentId } }))?.productName;

    await strapi.documents(PRODUCT_UID).update({ documentId: product.documentId, locale: "uk", data: { name: "Locale draft" } });
    assert.equal(await nameOfMark(), "Locale mark", "the published name ranks first");
    await strapi.documents(PRODUCT_UID).unpublish({ documentId: product.documentId, locale: "uk" });
    assert.equal(await nameOfMark(), "Locale draft");
    await strapi.documents(PRODUCT_UID).discardDraft({ documentId: product.documentId, locale: "ru" });
    assert.equal(await nameOfMark(), "Locale draft");

    await strapi.documents(PRODUCT_UID).delete({ documentId: product.documentId, locale: "uk" });
    assert.equal(await nameOfMark(), "Локаль", "the mark stays while a locale is left");
    assert.equal((await ownStockStatus(strapi, product.documentId)).ownStock, true);

    await strapi.documents(PRODUCT_UID).delete({ documentId: product.documentId, locale: "ru" });
    assert.equal(await isMarked(product), false);
  });
});
