import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import { PRODUCT_UID, createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";
import { afterCommit, refusingCommits, takeOver } from "./support/supplier-runs.mjs";
import { BASE, createSite, fakeAdapter } from "./support/supplier-site.mjs";

const require = createRequire(import.meta.url);
const { runSupplier } = require("../src/supplier-watch/run.js");
const { allowedChanges, applyChanges, maxChangeShareOf, minChangeFloorOf, planChanges, safetyBlock } = require("../src/supplier-watch/apply.js");
const { loadSupplierWorkList } = require("../src/supplier-watch/work-list.js");
const { linkProductToSupplierItem } = require("../src/supplier-watch/link.js");
const { isDue } = require("../src/supplier-watch/scheduler.js");
const { kyivHour } = require("../src/supplier-watch/schedule.js");
const { SUPPLIER_ITEM_UID, SUPPLIER_LINK_UID, SUPPLIER_UID, SUPPLIER_WATCH_SETTINGS_UID, SUPPLIER_WATCH_UID } = require("../src/supplier-watch/content-types.js");
const { formatMcpRunReport } = require("../src/supplier-watch/mcp-report.js");

describe("supplier watch safety valve", () => {
  const crawl = (...statuses) => ({ watches: statuses.map((status) => ({ status })) });

  test("blocks when more than half of the watches failed, even without changes", () => {
    assert.equal(safetyBlock({ crawl: crawl("ok", "failed", "failed"), changedProducts: 0, linkedProducts: 10, maxChangeShare: 0.3 }).code, "too-many-failed-watches");
    assert.equal(safetyBlock({ crawl: crawl("ok", "failed"), changedProducts: 0, linkedProducts: 10, maxChangeShare: 0.3 }), null);
  });

  test("blocks when the changed share of linked products exceeds the limit", () => {
    assert.equal(safetyBlock({ crawl: crawl("ok"), changedProducts: 3, linkedProducts: 10, maxChangeShare: 0.3, minChangeFloor: 0 }), null);
    const blocked = safetyBlock({ crawl: crawl("ok"), changedProducts: 4, linkedProducts: 10, maxChangeShare: 0.3, minChangeFloor: 0 });
    assert.equal(blocked.code, "max-change-share");
    assert.equal(blocked.changedProducts, 4);
    assert.equal(blocked.linkedProducts, 10);
    assert.equal(blocked.allowedChanges, 3);
  });

  test("a small catalogue may change up to the floor, a large one up to the share rounded up", () => {
    assert.equal(allowedChanges({ linkedProducts: 3, maxChangeShare: 0.3, minChangeFloor: 5 }), 5);
    assert.equal(allowedChanges({ linkedProducts: 10, maxChangeShare: 0.3, minChangeFloor: 0 }), 3, "0.3 of 10 is 3, not 4");
    assert.equal(allowedChanges({ linkedProducts: 11, maxChangeShare: 0.3, minChangeFloor: 0 }), 4);
    assert.equal(allowedChanges({ linkedProducts: 100, maxChangeShare: 0.3, minChangeFloor: 5 }), 30);
    assert.equal(safetyBlock({ crawl: crawl("ok"), changedProducts: 1, linkedProducts: 3, maxChangeShare: 0.3 }), null, "the default floor is 5");
    assert.equal(safetyBlock({ crawl: crawl("ok"), changedProducts: 5, linkedProducts: 3, maxChangeShare: 0.3 }), null);
    assert.equal(safetyBlock({ crawl: crawl("ok"), changedProducts: 6, linkedProducts: 8, maxChangeShare: 0.3 }).code, "max-change-share");
    assert.equal(safetyBlock({ crawl: crawl("ok"), changedProducts: 31, linkedProducts: 100, maxChangeShare: 0.3, minChangeFloor: 5 }).allowedChanges, 30);
    assert.equal(minChangeFloorOf({ minChangeFloor: 2 }), 2);
    assert.equal(minChangeFloorOf({ minChangeFloor: 0 }), 0);
    assert.equal(minChangeFloorOf({ minChangeFloor: null }), 5);
    assert.equal(minChangeFloorOf({ minChangeFloor: -1 }), 5);
  });

  test("an invalid limit falls back to the default share", () => {
    assert.equal(maxChangeShareOf({ maxChangeShare: "0.5" }), 0.5);
    assert.equal(maxChangeShareOf({ maxChangeShare: null }), 0.3);
    assert.equal(maxChangeShareOf({ maxChangeShare: 2 }), 0.3);
  });
});

describe("supplier watch apply on Strapi", { skip: SKIP_REASON }, () => {
  let app;
  let strapi;
  let fixtures;
  let clock = Date.parse("2026-12-01T03:00:00.000Z");
  let sequence = 0;
  const now = () => new Date(clock);
  let refreshCalls = [];
  const refresh = async (_strapi, options) => {
    refreshCalls.push(options);
    return { ok: true, status: 200 };
  };

  before(async () => {
    app = await startStrapi({ name: "supplier_watch_apply" });
    strapi = app.strapi;
    fixtures = createOrderFixtures(strapi);
  });

  after(() => app?.stop());

  const setup = async ({ watches = 1, mode = "apply", maxChangeShare = 1, minChangeFloor } = {}) => {
    sequence += 1;
    const supplier = await strapi.documents(SUPPLIER_UID).create({
      data: {
        name: `Supplier ${sequence}`,
        baseUrl: BASE,
        adapter: "kalyanchik-opt",
        enabled: true,
        mode,
        maxChangeShare,
        ...(minChangeFloor === undefined ? {} : { minChangeFloor }),
      },
    });
    const created = [];
    for (let index = 0; index < watches; index += 1) {
      created.push(
        await strapi.documents(SUPPLIER_WATCH_UID).create({
          data: { supplier: supplier.documentId, title: `Watch ${sequence}.${index}`, listingUrl: `${BASE}listing-${sequence}-${index}/` },
        })
      );
    }
    return { supplier, watches: created, path: (index = 0) => `listing-${sequence}-${index}/` };
  };

  const run = (supplier, site, { fetchText = site.fetchText, ...options } = {}) => {
    clock += 24 * 60 * 60 * 1000;
    return runSupplier({
      strapi,
      supplier: supplier.documentId,
      now,
      deps: { fetchText, adapter: fakeAdapter, refresh },
      ...options,
    });
  };

  const itemOf = (supplier, externalId) =>
    strapi.db.query(SUPPLIER_ITEM_UID).findOne({ where: { supplier: { documentId: supplier.documentId }, externalId } });

  const link = async (supplier, externalId, product, { supplierOption = null } = {}) => {
    const item = await itemOf(supplier, externalId);
    await linkProductToSupplierItem(strapi, { product: product.documentId, supplierItem: item.documentId, supplierOption });
  };

  const createLinked = async (supplier, externalId, options = {}) => {
    const { publish = true, stock = 2, price = 100 } = options;
    const product = await fixtures.createProduct({
      name: `Linked ${externalId} ${sequence}`,
      ruName: `Связан ${externalId}`,
      publish,
      stock,
      price,
    });
    await link(supplier, externalId, product, options);
    return product;
  };

  const rows = (product) =>
    fixtures
      .products()
      .where("document_id", product.documentId)
      .orderBy("id")
      .select("id", "locale", "published_at", "name", "price", "number_of", "stock_base", "updated_at");

  const prices = async (product) => (await rows(product)).map((row) => Number(row.price));
  const stocks = async (product) => (await rows(product)).map((row) => [Number(row.number_of), Number(row.stock_base)]);
  const supplierRow = (supplier) => strapi.db.query(SUPPLIER_UID).findOne({ where: { documentId: supplier.documentId } });

  test("price and stock reach every locale and both draft and published rows, with one storefront refresh", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    site.product("101", { price: 1000 });
    site.product("102", { price: 500 });
    site.listing(path(), ["101", "102"]);
    await run(supplier, site, { mode: "report" });

    const priced = await createLinked(supplier, "101");
    const stocked = await createLinked(supplier, "102", { price: 500 });
    await strapi.documents(PRODUCT_UID).update({ documentId: priced.documentId, locale: "uk", data: { name: "Draft name" } });
    const beforeApply = await rows(priced);
    assert.equal(beforeApply.length, 4);
    site.product("101", { price: 1100 });
    site.product("102", { inStock: false });
    refreshCalls = [];

    const result = await run(supplier, site);

    assert.equal(result.status, "ok");
    assert.equal(result.mode, "apply");
    assert.deepEqual(
      result.apply.changes.map((change) => [change.productName, change.field, change.from, change.to, change.status]),
      [
        [priced.name, "price", 100, 1100, "applied"],
        [stocked.name, "numberOf", 2, 0, "applied"],
      ]
    );
    assert.equal(result.apply.written, 2);
    assert.deepEqual(refreshCalls, [
      {
        documentIds: [priced.documentId, stocked.documentId],
        stockDocumentIds: [stocked.documentId],
        reason: "a supplier watch run",
      },
    ]);
    assert.deepEqual(await prices(priced), [1100, 1100, 1100, 1100]);
    assert.deepEqual(await stocks(stocked), [
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
    ]);
    const priceRows = await rows(priced);
    assert.deepEqual(
      priceRows.map((row) => new Date(row.updated_at).getTime()),
      beforeApply.map((row) => new Date(row.updated_at).getTime()),
      "the draft keeps its modified state"
    );
    assert.equal(priceRows.filter((row) => row.published_at).length, 2, "nothing is published or unpublished");
    assert.equal(priceRows.find((row) => row.locale === "uk" && row.published_at).name, priced.name, "the draft is not published");
    assert.equal(priceRows.find((row) => row.locale === "uk" && !row.published_at).name, "Draft name");

    const stored = await supplierRow(supplier);
    assert.equal(stored.lastRunStatus, "ok");
    assert.equal(new Date(stored.lastRunAt).getTime(), clock);
    assert.equal(stored.lastRunSummary.written, 2);
    assert.equal(stored.lastRunSummary.priceChanges, 1);
    assert.equal(stored.lastRunSummary.stockChanges, 1);
    assert.equal(stored.lastRunSummary.watches.length, 1);
    assert.equal(stored.lastRunSummary.watches[0].status, "ok");
    assert.equal(Object.hasOwn(stored.lastRunSummary, "apply"), false, "the summary is compact");

    refreshCalls = [];
    const again = await run(supplier, site);
    assert.equal(again.status, "ok");
    assert.deepEqual(again.apply.changes, []);
    assert.equal(again.apply.written, 0);
    assert.equal(again.refresh, null);
    assert.equal(refreshCalls.length, 0, "an idle re-run does not refresh the storefront");
    assert.deepEqual(await prices(priced), [1100, 1100, 1100, 1100]);
  });

  test("a draft-only product is updated but never published", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    site.product("201", { price: 700 });
    site.listing(path(), ["201"]);
    await run(supplier, site, { mode: "report" });
    const product = await createLinked(supplier, "201", { publish: false, stock: 0 });
    refreshCalls = [];

    const result = await run(supplier, site);

    assert.equal(result.status, "ok");
    assert.deepEqual(
      result.apply.changes.map((change) => [change.field, change.to, change.status, change.productPublished]),
      [
        ["price", 700, "applied", false],
        ["numberOf", 10, "applied", false],
      ]
    );
    const after = await rows(product);
    assert.equal(after.length, 2);
    assert.ok(after.every((row) => row.published_at === null));
    assert.deepEqual(await prices(product), [700, 700]);
    assert.deepEqual(await stocks(product), [
      [10, 10],
      [10, 10],
    ]);
  });

  test("report mode, and a report override of an apply supplier, write no product", async () => {
    const { supplier, path } = await setup({ mode: "report" });
    const site = createSite();
    site.product("301", { price: 900 });
    site.listing(path(), ["301"]);
    await run(supplier, site);
    const product = await createLinked(supplier, "301");
    refreshCalls = [];

    const raised = await run(supplier, site, { mode: "apply" });
    assert.equal(raised.mode, "report", "a run cannot raise the supplier's mode");
    assert.deepEqual(
      raised.apply.changes.map((change) => [change.field, change.to, change.status]),
      [["price", 900, "planned"]]
    );

    await strapi.documents(SUPPLIER_UID).update({ documentId: supplier.documentId, data: { mode: "apply" } });
    const lowered = await run(supplier, site, { mode: "report" });
    assert.equal(lowered.mode, "report");
    assert.equal(lowered.apply.changes[0].status, "planned");
    assert.equal(lowered.apply.written, 0);

    assert.deepEqual(await prices(product), [100, 100, 100, 100]);
    assert.equal(refreshCalls.length, 0);
  });

  test("an apply run leaves a product alone while its only supplier item is ignored by a person, and follows it again after unignore", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    site.product("351", { price: 900, inStock: false });
    site.listing(path(), ["351"]);
    await run(supplier, site, { mode: "report" });
    const product = await createLinked(supplier, "351");
    const documentId = (await itemOf(supplier, "351")).documentId;
    await strapi.documents(SUPPLIER_ITEM_UID).update({ documentId, data: { state: "ignored" } });
    refreshCalls = [];

    const ignored = await run(supplier, site);
    assert.equal(ignored.status, "ok");
    assert.deepEqual(ignored.apply.changes, []);
    assert.deepEqual(ignored.apply.unusedSuppliers.map((entry) => [entry.reason, entry.products]), [["item-ignored", 1]]);
    assert.deepEqual(await prices(product), [100, 100, 100, 100]);
    assert.deepEqual(await stocks(product), Array(4).fill([2, 2]));
    assert.equal(refreshCalls.length, 0);

    await strapi.documents(SUPPLIER_ITEM_UID).update({ documentId, data: { state: "linked" } });
    const restored = await run(supplier, site);
    assert.deepEqual(restored.apply.changes.map((change) => [change.field, change.to, change.status]), [
      ["price", 900, "applied"],
      ["numberOf", 0, "applied"],
    ]);
    assert.deepEqual(await prices(product), [900, 900, 900, 900]);
    assert.deepEqual((await stocks(product)).map(([numberOf]) => numberOf), [0, 0, 0, 0]);
  });

  test("a restock hold keeps an empty product empty while the supplier has it, and survives zeroing and price writes", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    site.product("361", { price: 100 });
    site.product("362", { price: 100 });
    site.listing(path(), ["361", "362"]);
    await run(supplier, site, { mode: "report" });
    const empty = await createLinked(supplier, "361", { stock: 0 });
    const stocked = await createLinked(supplier, "362");
    const until = new Date(clock + 3 * 24 * 60 * 60 * 1000);
    const hold = (product) => fixtures.products().where("document_id", product.documentId).update({ restock_held_until: until });
    await hold(empty);
    await hold(stocked);
    const heldOf = async (product) => [...new Set((await rows(product).select("restock_held_until")).map((row) => new Date(row.restock_held_until).getTime()))];
    site.product("361", { price: 150 });
    site.product("362", { inStock: false });

    const held = await run(supplier, site);

    assert.deepEqual(held.apply.changes.map((change) => [change.productName, change.field, change.to]).sort(), [
      [empty.name, "price", 150],
      [stocked.name, "numberOf", 0],
    ].sort());
    assert.deepEqual(held.apply.warnings.map((warning) => [warning.productName, warning.code]), [[empty.name, "restock-held"]]);
    assert.deepEqual((await stocks(empty)).map(([numberOf]) => numberOf), [0, 0, 0, 0]);
    assert.deepEqual(await heldOf(empty), [until.getTime()]);
    assert.deepEqual(await heldOf(stocked), [until.getTime()]);

    clock += 4 * 24 * 60 * 60 * 1000;
    const released = await run(supplier, site);
    assert.deepEqual(released.apply.changes.map((change) => [change.productName, change.field, change.to]), [[empty.name, "numberOf", 10]]);
  });

  test("the safety valve blocks a run that would change too many linked products", async () => {
    const { supplier, path } = await setup({ maxChangeShare: 0.3, minChangeFloor: 1 });
    const site = createSite();
    for (const id of ["401", "402", "403", "404"]) site.product(id, { price: 100 });
    site.listing(path(), ["401", "402", "403", "404"]);
    await run(supplier, site);
    const products = [];
    for (const id of ["401", "402", "403", "404"]) products.push(await createLinked(supplier, id));
    site.product("401", { price: 150 });
    site.product("402", { price: 160 });
    site.product("403", { price: 170 });
    refreshCalls = [];

    const result = await run(supplier, site);

    assert.equal(result.status, "blocked");
    assert.equal(result.reason.code, "max-change-share");
    assert.equal(result.apply.blocked.changedProducts, 3);
    assert.equal(result.apply.blocked.linkedProducts, 4);
    assert.equal(result.apply.blocked.allowedChanges, 2);
    assert.equal(result.apply.minChangeFloor, 1);
    assert.equal(result.apply.written, 0);
    assert.ok(result.apply.changes.every((change) => change.status === "planned"));
    for (const product of products) assert.deepEqual(await prices(product), [100, 100, 100, 100]);
    assert.equal(refreshCalls.length, 0);
    const stored = await supplierRow(supplier);
    assert.equal(stored.lastRunStatus, "blocked");
    assert.equal(stored.lastRunSummary.blocked, "max-change-share");

    await strapi.documents(SUPPLIER_UID).update({ documentId: supplier.documentId, data: { maxChangeShare: 0.75 } });
    const allowed = await run(supplier, site);
    assert.equal(allowed.status, "ok");
    assert.equal(allowed.apply.written, 3);
    assert.deepEqual(await prices(products[0]), [150, 150, 150, 150]);
  });

  test("on a small catalogue the default floor lets a first apply through", async () => {
    const { supplier, path } = await setup({ maxChangeShare: 0.3 });
    const site = createSite();
    for (const id of ["451", "452", "453"]) site.product(id, { price: 100 });
    site.listing(path(), ["451", "452", "453"]);
    await run(supplier, site, { mode: "report" });
    const products = [];
    for (const id of ["451", "452", "453"]) products.push(await createLinked(supplier, id));
    site.product("451", { price: 130 });

    const result = await run(supplier, site);

    assert.equal(result.status, "ok");
    assert.equal(result.apply.minChangeFloor, 5);
    assert.equal(result.apply.written, 1);
    assert.deepEqual(await prices(products[0]), [130, 130, 130, 130]);
  });

  test("a failed or skipped crawl writes nothing", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    site.product("501", { price: 800 });
    site.listing(path(), ["501"]);
    await run(supplier, site, { mode: "report" });
    const product = await createLinked(supplier, "501");
    refreshCalls = [];

    site.fail(site.pageUrl(path()));
    const failed = await run(supplier, site);
    assert.equal(failed.status, "failed");
    assert.equal(failed.crawl.status, "failed");
    assert.deepEqual(failed.apply.changes, []);
    assert.equal((await supplierRow(supplier)).lastRunStatus, "failed");

    site.heal(site.pageUrl(path()));
    await strapi.documents(SUPPLIER_UID).update({ documentId: supplier.documentId, data: { enabled: false } });
    const skipped = await run(supplier, site);
    assert.equal(skipped.status, "skipped");
    assert.equal(skipped.reason.code, "supplier-disabled");

    assert.deepEqual(await prices(product), [100, 100, 100, 100]);
    assert.equal(refreshCalls.length, 0);
  });

  test("a partial run applies only items owned by watches that succeeded", async () => {
    const { supplier, path } = await setup({ watches: 2 });
    const site = createSite();
    site.product("601", { price: 100 });
    site.product("602", { price: 100, inStock: false });
    site.listing(path(0), ["601"]);
    site.listing(path(1), ["602"]);
    await run(supplier, site);
    const good = await createLinked(supplier, "601");
    const held = await createLinked(supplier, "602", { stock: 0 });
    assert.deepEqual((await run(supplier, site)).apply.changes, []);
    await fixtures.products().where("document_id", held.documentId).update({ number_of: 5, stock_base: 5 });

    site.product("601", { price: 120 });
    site.fail(site.pageUrl(path(1)));
    refreshCalls = [];
    const result = await run(supplier, site);

    assert.equal(result.status, "partial");
    assert.deepEqual(
      result.apply.changes.map((change) => [change.productDocumentId, change.field, change.status]),
      [[good.documentId, "price", "applied"]]
    );
    assert.deepEqual(
      result.apply.excluded.map((item) => [item.name, item.reason]),
      [["Кальян Hornet 602", "not-seen-this-run"]]
    );
    assert.deepEqual(await prices(good), [120, 120, 120, 120]);
    assert.deepEqual(await stocks(held), [
      [5, 5],
      [5, 5],
      [5, 5],
      [5, 5],
    ]);
    assert.deepEqual(refreshCalls, [{ documentIds: [good.documentId], stockDocumentIds: [], reason: "a supplier watch run" }]);
    assert.equal((await supplierRow(supplier)).lastRunStatus, "partial");
  });

  test("a brand listed in keepCostBrands keeps its purchase price even when only the item's brand names it", async () => {
    const { supplier, watches, path } = await setup();
    const site = createSite();
    site.product("801", { price: 120 });
    site.listing(path(), ["801"]);
    const crawled = await run(supplier, site, { mode: "report" });
    const product = await createLinked(supplier, "801", { price: 120 });
    await fixtures.products().where("document_id", product.documentId).update({ purchase_price: 70 });
    const item = await itemOf(supplier, "801");
    await strapi.db.query(SUPPLIER_ITEM_UID).update({ where: { id: item.id }, data: { brand: "Swipe" } });
    const confirmedCosts = new Map([[item.documentId, { externalId: "801", price: 63, changedAt: null }]]);
    const planned = async () => {
      const workList = await loadSupplierWorkList({ strapi, supplier: supplier.documentId, runAt: crawled.crawl.startedAt, confirmedCosts });
      return planChanges({ workList, watchDocumentIds: new Set([watches[0].documentId]) }).changes.map((change) => [change.field, change.from, change.to]);
    };

    assert.deepEqual(await planned(), [["purchasePrice", 70, 63]]);
    const settings = await strapi.db.query(SUPPLIER_WATCH_SETTINGS_UID).create({ data: { keepCostBrands: ["swipe"] } });
    try {
      assert.deepEqual(await planned(), []);
    } finally {
      await strapi.db.query(SUPPLIER_WATCH_SETTINGS_UID).delete({ where: { id: settings.id } });
    }
  });

  test("a stock change made after the work list was read is re-read, not overwritten", async () => {
    const { supplier, watches, path } = await setup();
    const site = createSite();
    site.product("701", { inStock: true });
    site.listing(path(), ["701"]);
    await run(supplier, site, { mode: "report" });
    const product = await createLinked(supplier, "701", { price: 1000 });
    site.product("701", { inStock: false });
    const crawled = await run(supplier, site, { mode: "report" });

    const workList = await loadSupplierWorkList({ strapi, supplier: supplier.documentId, runAt: crawled.crawl.startedAt });
    const plan = planChanges({ workList, watchDocumentIds: new Set([watches[0].documentId]) });
    assert.deepEqual(
      plan.changes.map((change) => [change.field, change.from, change.to]),
      [["numberOf", 2, 0]]
    );
    await fixtures.products().where("document_id", product.documentId).update({ number_of: 1, stock_base: 1 });

    const stale = { ...plan, context: null };
    const skipped = await applyChanges(strapi, stale);
    assert.equal(skipped.written, 0, "without the item to re-read, a moved product is only skipped");
    assert.equal(stale.changes[0].status, "skipped");
    assert.equal(stale.changes[0].skipCode, "product-changed");
    assert.equal(skipped.warnings[0].code, "product-changed");
    assert.deepEqual(await stocks(product), [
      [1, 1],
      [1, 1],
      [1, 1],
      [1, 1],
    ]);

    await fixtures.products().where("document_id", product.documentId).update({ number_of: 3, stock_base: 3 });
    const retried = planChanges({ workList, watchDocumentIds: new Set([watches[0].documentId]) });
    const outcome = await applyChanges(strapi, retried);
    assert.equal(outcome.written, 1, "the moved product is re-read and written once the others are done");
    assert.deepEqual(outcome.warnings, []);
    assert.deepEqual(
      retried.changes.map((change) => [change.field, change.from, change.to, change.status, change.skipCode ?? null]),
      [["numberOf", 3, 0, "applied", null]],
      "the retry diffs the current rows, not the stale snapshot"
    );
    assert.deepEqual(await stocks(product), [
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
    ]);
  });

  test("a link moved to another existing supplier item invalidates planned changes", async () => {
    const { supplier, watches, path } = await setup();
    const site = createSite();
    site.product("703", { price: 1200 });
    site.product("704", { price: 100 });
    site.listing(path(), ["703", "704"]);
    const crawled = await run(supplier, site, { mode: "report" });
    const product = await createLinked(supplier, "703", { price: 100 });
    const first = await itemOf(supplier, "703");
    const second = await itemOf(supplier, "704");
    const link = await strapi.db.query(SUPPLIER_LINK_UID).findOne({ where: { product: product.documentId } });
    const workList = await loadSupplierWorkList({ strapi, supplier: supplier.documentId, runAt: crawled.crawl.startedAt });
    const plan = planChanges({ workList, watchDocumentIds: new Set([watches[0].documentId]) });
    assert.deepEqual(plan.changes.map(({ field, to }) => [field, to]), [["price", 1200]]);

    await strapi.documents(SUPPLIER_LINK_UID).update({
      documentId: link.documentId,
      data: { supplierItem: second.documentId },
    });

    const outcome = await applyChanges(strapi, plan);
    assert.equal(outcome.written, 0);
    assert.deepEqual(outcome.warnings.map(({ code }) => code), ["supplier-item-changed"]);
    assert.equal((await itemOf(supplier, "703")).documentId, first.documentId);
    assert.deepEqual(await prices(product), [100, 100, 100, 100]);
  });

  for (const edit of ["changes the supplier option", "adds a supplier link"]) {
    test(`a product edit that ${edit} after planning stops the planned restock`, async () => {
      const { supplier, watches, path } = await setup();
      const site = createSite();
      site.product("705", { price: 100, options: [{ name: "Blue", id: "1" }] });
      site.product("706", { price: 100, inStock: false });
      site.listing(path(), ["705", "706"]);
      const crawled = await run(supplier, site, { mode: "report" });
      const product = await createLinked(supplier, "705", { stock: 0, supplierOption: "Blue" });
      const workList = await loadSupplierWorkList({ strapi, supplier: supplier.documentId, runAt: crawled.crawl.startedAt });
      const plan = planChanges({ workList, watchDocumentIds: new Set([watches[0].documentId]) });
      assert.deepEqual(plan.changes.map(({ field, from, to }) => [field, from, to]), [["numberOf", 0, 10]]);

      if (edit === "changes the supplier option") await link(supplier, "705", product, { supplierOption: "Red" });
      else await link(supplier, "706", product);

      const outcome = await applyChanges(strapi, plan);

      assert.equal(outcome.written, 0);
      assert.deepEqual(outcome.warnings.map(({ code }) => code), ["supplier-item-changed"]);
      assert.equal(plan.changes[0].skipCode, "supplier-item-changed");
      assert.ok((await stocks(product)).every(([numberOf, stockBase]) => numberOf === 0 && stockBase === 0));
    });
  }

  test("a hold set after the work list was read stops the planned restock", async () => {
    const { supplier, watches, path } = await setup();
    const site = createSite();
    site.product("711", { inStock: false, price: 100 });
    site.listing(path(), ["711"]);
    await run(supplier, site, { mode: "report" });
    const product = await createLinked(supplier, "711", { stock: 0 });
    site.product("711", { inStock: true, price: 100 });
    const crawled = await run(supplier, site, { mode: "report" });

    const workList = await loadSupplierWorkList({ strapi, supplier: supplier.documentId, runAt: crawled.crawl.startedAt });
    const plan = planChanges({ workList, watchDocumentIds: new Set([watches[0].documentId]) });
    assert.deepEqual(plan.changes.map((change) => [change.field, change.from, change.to]), [["numberOf", 0, 10]]);
    const until = new Date(clock + 3 * 24 * 60 * 60 * 1000);
    await fixtures.products().where("document_id", product.documentId).update({ restock_held_until: until });

    const outcome = await applyChanges(strapi, plan);

    assert.equal(outcome.written, 0);
    assert.deepEqual(plan.changes, []);
    assert.deepEqual(outcome.warnings.map((warning) => warning.code), ["restock-held"]);
    assert.deepEqual((await stocks(product)).map(([numberOf]) => numberOf), [0, 0, 0, 0]);
    const held = await fixtures.products().where("document_id", product.documentId).select("restock_held_until");
    assert.deepEqual([...new Set(held.map((row) => new Date(row.restock_held_until).getTime()))], [until.getTime()]);
  });

  test("an item missing from this run's listing keeps its product stock instead of restocking from old data", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    for (const id of ["901", "902", "903"]) site.product(id, { price: 100, inStock: true });
    site.listing(path(), ["901", "902", "903"]);
    await run(supplier, site, { mode: "report" });
    const soldOut = await createLinked(supplier, "901");
    await createLinked(supplier, "902");
    assert.deepEqual((await run(supplier, site)).apply.changes, []);
    assert.equal((await itemOf(supplier, "901")).state, "linked");
    await fixtures.products().where("document_id", soldOut.documentId).update({ number_of: 0, stock_base: 0 });
    site.listing(path(), ["902", "903"]);
    refreshCalls = [];

    const result = await run(supplier, site);

    assert.equal(result.status, "ok");
    assert.deepEqual(result.apply.changes, []);
    assert.deepEqual(
      result.apply.excluded.map((item) => [item.externalId, item.reason]),
      [["901", "not-seen-this-run"]]
    );
    assert.deepEqual(await stocks(soldOut), [
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
    ]);
    assert.equal(refreshCalls.length, 0);
    assert.equal((await supplierRow(supplier)).lastRunSummary.notSeenItems, 1);
    assert.ok(
      formatMcpRunReport(result).some((line) => line.includes("Кальян Hornet 901") && line.includes("немає в лістингу")),
      "the report names the item that was not checked"
    );
  });

  test("an out-of-stock supplier item zeroes every row when the rows disagree on stock", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    site.product("951", { price: 100 });
    site.listing(path(), ["951"]);
    await run(supplier, site, { mode: "report" });
    const product = await createLinked(supplier, "951", { stock: 5 });
    await fixtures.products().where("document_id", product.documentId).whereNull("published_at").update({ number_of: 0, stock_base: 0 });
    assert.deepEqual((await stocks(product)).map(([stock]) => stock).sort(), [0, 0, 5, 5]);
    site.product("951", { inStock: false });

    const result = await run(supplier, site);

    assert.deepEqual(
      result.apply.changes.map((change) => [change.field, change.from, change.to, change.status]),
      [["numberOf", 5, 0, "applied"]]
    );
    assert.deepEqual(await stocks(product), [
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
    ]);
  });

  test("a run that finds the supplier locked returns skipped without touching it", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    site.product("801");
    site.listing(path(), ["801"]);
    await strapi.db
      .query(SUPPLIER_UID)
      .update({ where: { documentId: supplier.documentId }, data: { lastRunStatus: "running", lastRunAt: new Date(clock + 24 * 60 * 60 * 1000) } });

    const result = await run(supplier, site);

    assert.equal(result.status, "skipped");
    assert.equal(result.reason.code, "already-running");
    assert.equal(site.requests.length, 0);
    assert.equal((await supplierRow(supplier)).lastRunStatus, "running");
  });

  test("a product linked while the crawl reads the supplier is left alone until a run reads its page", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    site.product("1001", { price: 100, options: [{ name: "Синій", id: "1" }] });
    site.listing(path(), ["1001"]);
    await run(supplier, site, { mode: "report" });
    const item = await itemOf(supplier, "1001");
    site.product("1001", { options: [{ name: "Синій", id: "1" }, { name: "Червоний", id: "2" }] });
    const product = await fixtures.createProduct({ name: `Mid-run ${sequence}`, ruName: "Посреди", stock: 5, price: 100 });
    let linked = false;
    const fetchText = async (url) => {
      const response = await site.fetchText(url);
      if (!linked) {
        linked = true;
        await linkProductToSupplierItem(strapi, { product: product.documentId, supplierItem: item.documentId, supplierOption: "Червоний" });
      }
      return response;
    };
    refreshCalls = [];

    const result = await run(supplier, site, { fetchText });

    assert.deepEqual(result.apply.changes, [], "the item's stored colours predate this run");
    assert.deepEqual(
      result.apply.excluded.map((entry) => [entry.externalId, entry.reason]),
      [["1001", "page-not-read-this-run"]]
    );
    assert.deepEqual(await stocks(product), [
      [5, 5],
      [5, 5],
      [5, 5],
      [5, 5],
    ]);
    assert.equal(refreshCalls.length, 0);
    assert.equal((await supplierRow(supplier)).lastRunSummary.pageNotReadItems, 1);
    assert.ok(formatMcpRunReport(result).some((line) => line.includes("Кальян Hornet 1001") && line.includes("дані постачальника цього разу не оновлено")));

    const next = await run(supplier, site);
    assert.deepEqual(next.apply.excluded, []);
    assert.deepEqual(next.apply.changes, [], "the colour is listed, so the stock stays");
    assert.deepEqual((await itemOf(supplier, "1001")).options.map((option) => option.name), ["Синій", "Червоний"]);
    assert.deepEqual(await stocks(product), [
      [5, 5],
      [5, 5],
      [5, 5],
      [5, 5],
    ]);
  });

  test("a link that lost its supplier item keeps the product from being zeroed and the report asks to delete it", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    site.product("1101", { price: 1000, inStock: false });
    site.product("1102", { price: 1000 });
    site.listing(path(), ["1101", "1102"]);
    await run(supplier, site, { mode: "report" });
    const product = await createLinked(supplier, "1101", { stock: 2, price: 1000 });
    await link(supplier, "1102", product);
    const lost = await itemOf(supplier, "1102");
    await strapi.db.query(SUPPLIER_ITEM_UID).delete({ where: { id: lost.id } });
    refreshCalls = [];

    const result = await run(supplier, site);

    assert.equal(result.status, "ok");
    assert.deepEqual(result.apply.changes, []);
    assert.deepEqual(
      result.apply.warnings.map((warning) => [warning.code, warning.productDocumentId, warning.productName]),
      [["broken-link", product.documentId, product.name]]
    );
    assert.match(formatMcpRunReport(result).join("\n"), new RegExp(`• ${product.name}: одна з прив'язок товару вказує на товар постачальника чи постачальника, якого вже немає в базі`));
    assert.deepEqual(await stocks(product), [
      [2, 2],
      [2, 2],
      [2, 2],
      [2, 2],
    ]);
    assert.equal(refreshCalls.length, 0);

    const links = await strapi.db.query(SUPPLIER_LINK_UID).findMany({ where: { product: product.documentId }, populate: { supplierItem: true } });
    const broken = links.filter((entry) => !entry.supplierItem);
    assert.equal(broken.length, 1);
    await strapi.db.query(SUPPLIER_LINK_UID).delete({ where: { id: broken[0].id } });
    const cleaned = await run(supplier, site);
    assert.deepEqual(
      cleaned.apply.changes.map((change) => [change.field, change.to, change.reason, change.status]),
      [["numberOf", 0, "supplier-out-of-stock", "applied"]]
    );
  });

  test("only a scheduled full run moves the night schedule; manual and partial runs never delay it", async () => {
    const { supplier, watches, path } = await setup({ watches: 2 });
    await strapi.documents(SUPPLIER_UID).update({ documentId: supplier.documentId, data: { runHour: kyivHour(new Date(clock)) } });
    const site = createSite();
    site.product("1201", { price: 100 });
    site.product("1202", { price: 100 });
    site.listing(path(0), ["1201"]);
    site.listing(path(1), ["1202"]);
    await run(supplier, site, { scheduled: true });
    const scheduled = await supplierRow(supplier);
    assert.equal(new Date(scheduled.lastScheduledRunAt).getTime(), clock);
    assert.equal(scheduled.lastScheduledRunStatus, "ok");
    assert.equal(new Date(scheduled.lastFullRunAt).getTime(), clock);
    const scheduledAt = clock;
    const dueAt = new Date(scheduledAt + 7 * 24 * 60 * 60 * 1000);

    await run(supplier, site);
    assert.equal(new Date((await supplierRow(supplier)).lastFullRunAt).getTime(), clock, "a manual full run is still recorded as full");
    await run(supplier, site, { mode: "report" });
    await run(supplier, site, { watchDocumentIds: [watches[0].documentId], scheduled: true });
    site.fail(site.pageUrl(path(0)));
    const failedManual = await run(supplier, site, { mode: "report" });
    assert.equal(failedManual.status, "partial");

    const after = await supplierRow(supplier);
    assert.equal(new Date(after.lastRunAt).getTime(), clock, "the lock bookkeeping follows every run");
    assert.equal(new Date(after.lastScheduledRunAt).getTime(), scheduledAt, "manual and partial runs leave the schedule alone");
    assert.equal(after.lastScheduledRunStatus, "ok");
    assert.equal(isDue(after, dueAt), true, "the weekly run is due on time");
    assert.equal(isDue(after, new Date(dueAt.getTime() - 24 * 60 * 60 * 1000)), false);

    site.heal(site.pageUrl(path(0)));
    await strapi.documents(SUPPLIER_UID).update({ documentId: supplier.documentId, data: { mode: "report" } });
    await run(supplier, site, { mode: "apply", scheduled: true });
    assert.equal(new Date((await supplierRow(supplier)).lastScheduledRunAt).getTime(), clock, "a scheduled run in the supplier's own mode counts");
  });

  test("an apply run that fails midway reports what was written and what was not", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    for (const id of ["1301", "1302", "1303"]) site.product(id, { price: 100 });
    site.listing(path(), ["1301", "1302", "1303"]);
    await run(supplier, site, { mode: "report" });
    const written = await createLinked(supplier, "1301");
    const failing = await createLinked(supplier, "1302");
    const never = await createLinked(supplier, "1303");
    for (const id of ["1301", "1302", "1303"]) site.product(id, { price: 200 });
    await strapi.db.connection.raw(`
      create or replace function supplier_watch_test_fail() returns trigger as $$
      begin
        if new.document_id = '${failing.documentId}' then raise exception 'injected write failure'; end if;
        return new;
      end $$ language plpgsql`);
    await strapi.db.connection.raw(
      "create trigger supplier_watch_test_fail before update on products for each row execute function supplier_watch_test_fail()"
    );
    refreshCalls = [];
    let result;
    try {
      result = await run(supplier, site);
    } finally {
      await strapi.db.connection.raw("drop trigger if exists supplier_watch_test_fail on products");
      await strapi.db.connection.raw("drop function if exists supplier_watch_test_fail()");
    }

    assert.equal(result.status, "failed");
    assert.equal(result.reason.code, "apply-error");
    assert.match(result.reason.message, /injected write failure/);
    assert.deepEqual(
      result.apply.changes.map((change) => [change.productDocumentId, change.status]),
      [
        [written.documentId, "applied"],
        [failing.documentId, "not-applied"],
        [never.documentId, "not-applied"],
      ]
    );
    assert.equal(result.apply.written, 1);
    assert.deepEqual(await prices(written), [200, 200, 200, 200]);
    assert.deepEqual(await prices(failing), [100, 100, 100, 100]);
    assert.deepEqual(await prices(never), [100, 100, 100, 100]);
    assert.equal(refreshCalls.length, 1, "what was written still reaches the storefront");
    assert.equal((await supplierRow(supplier)).lastRunSummary.notAppliedChanges, 2);

    const text = formatMcpRunReport(result).join("\n");
    assert.match(text, /Обхід: помилка — помилка під час запису змін: .*injected write failure/);
    assert.match(text, /До помилки записано зміни 1 товарів/);
    assert.match(text, new RegExp(`Змінено ціни \\(1\\):\\n• ${written.name}: 100 → 200 грн`));
    assert.match(text, new RegExp(`Не змінено \\(2\\):\\n• ціна, ${failing.name}: 100 → 200 грн — не записано через помилку`));
  });

  const reportedThenLinked = async (...ids) => {
    const { supplier, path } = await setup();
    const site = createSite();
    for (const id of ids) site.product(id, { price: 100 });
    site.listing(path(), ids);
    await run(supplier, site, { mode: "report" });
    const products = [];
    for (const id of ids) products.push(await createLinked(supplier, id));
    for (const id of ids) site.product(id, { price: 200 });
    refreshCalls = [];
    return { supplier, site, products };
  };

  test("a product change the database refuses at COMMIT is reported as not applied", async () => {
    const { supplier, site, products: [written, refused, never] } = await reportedThenLinked("1331", "1332", "1333");
    const when = `new.document_id = '${refused.documentId}'`;
    const result = await refusingCommits(strapi, { table: "products", when }, () => run(supplier, site));

    assert.deepEqual([result.status, result.reason?.code], ["failed", "apply-error"]);
    assert.match(result.reason.message, /refused at commit/);
    assert.deepEqual(result.apply.changes.map((change) => [change.productDocumentId, change.status]), [
      [written.documentId, "applied"],
      [refused.documentId, "not-applied"],
      [never.documentId, "not-applied"],
    ]);
    assert.equal(result.apply.written, 1);
    for (const [product, price] of [[written, 200], [refused, 100], [never, 100]]) {
      assert.deepEqual(await prices(product), [price, price, price, price]);
    }
    assert.deepEqual(refreshCalls.map(({ documentIds }) => documentIds), [[written.documentId]]);
    const { lastRunSummary } = await supplierRow(supplier);
    assert.deepEqual([lastRunSummary.written, lastRunSummary.notAppliedChanges], [1, 2]);

    const next = await run(supplier, site);
    assert.deepEqual([next.status, next.apply.written], ["ok", 2]);
    for (const product of [refused, never]) assert.deepEqual(await prices(product), [200, 200, 200, 200]);
  });

  test("a supplier item the database refuses at COMMIT decides nothing and is not in the saved summary", async () => {
    const { supplier, site, products: [refused, written] } = await reportedThenLinked("1341", "1342");
    site.product("1343");
    site.listing(`listing-${sequence}-0/`, ["1341", "1342", "1343"]);
    const when = "new.external_id = '1343' or (new.external_id = '1341' and new.price = 200)";
    const result = await refusingCommits(strapi, { table: "supplier_items", when }, () => run(supplier, site));

    assert.equal(result.status, "ok");
    assert.deepEqual(result.apply.changes.map((change) => [change.productDocumentId, change.status]), [[written.documentId, "applied"]]);
    assert.deepEqual(await prices(refused), [100, 100, 100, 100]);
    assert.deepEqual(result.apply.excluded.map(({ reason }) => reason), ["not-seen-this-run"]);
    const { new: fresh, gone, errors } = (await supplierRow(supplier)).lastRunSummary.watches[0];
    assert.deepEqual({ fresh, gone, errors }, { fresh: 0, gone: 0, errors: 2 });

    const next = await run(supplier, site);
    assert.deepEqual(next.apply.changes.map((change) => [change.productDocumentId, change.status]), [[refused.documentId, "applied"]]);
    assert.deepEqual(await prices(refused), [200, 200, 200, 200]);
    assert.equal((await supplierRow(supplier)).lastRunSummary.watches[0].new, 1);
  });

  test("an apply run whose lock was taken over changes no more products and leaves the newer run its status", async () => {
    const { supplier, site, products: [written, never] } = await reportedThenLinked("1311", "1312");
    const before = await supplierRow(supplier);
    let end;
    const result = await afterCommit(
      strapi,
      async () => (await prices(written))[0] === 200,
      async () => {
        end = await takeOver(strapi, before);
      },
      () => run(supplier, site)
    );

    assert.deepEqual([result.status, result.reason.code], ["failed", "run-lost"]);
    assert.deepEqual(result.apply.changes.map((change) => [change.productDocumentId, change.status]), [
      [written.documentId, "applied"],
      [never.documentId, "not-applied"],
    ]);
    assert.deepEqual(await prices(never), [100, 100, 100, 100]);
    assert.equal(refreshCalls.length, 1, "what was written still reaches the storefront");
    const after = await supplierRow(supplier);
    assert.equal(after.lastRunStatus, "running");
    assert.deepEqual(after.lastRunSummary, before.lastRunSummary);
    assert.match(formatMcpRunReport(result).join("\n"), /Обхід: помилка — .*інший процес/);
    await end();
    assert.equal((await supplierRow(supplier)).lastRunStatus, "ok");
  });

  test("a run whose lock was taken over after its last write saves no summary, status or full run", async () => {
    const { supplier, site, products: [product] } = await reportedThenLinked("1321");
    const before = await supplierRow(supplier);
    let end;
    const result = await run(supplier, site, {
      deps: {
        fetchText: site.fetchText,
        adapter: fakeAdapter,
        refresh: async () => {
          end = await takeOver(strapi, before);
          return { ok: true, status: 200 };
        },
      },
    });
    assert.equal(result.apply.written, 1);
    assert.deepEqual(await prices(product), [200, 200, 200, 200]);
    const after = await supplierRow(supplier);
    assert.equal(after.lastRunStatus, "running");
    assert.deepEqual(after.lastRunSummary, before.lastRunSummary);
    assert.deepEqual([after.lastFullRunAt, after.lastFullRunStatus], [before.lastFullRunAt, before.lastFullRunStatus]);
    await end();
    assert.deepEqual([result.status, result.reason?.code], ["failed", "run-lost"]);
    assert.match(formatMcpRunReport(result).join("\n"), /Обхід: помилка — .*інший процес/);
  });

  test("a product locked for the whole run is retried once and then skipped", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    site.product("1401", { price: 1000 });
    site.product("1402", { price: 1000 });
    site.listing(path(), ["1401", "1402"]);
    await run(supplier, site, { mode: "report" });
    const busy = await createLinked(supplier, "1401");
    const free = await createLinked(supplier, "1402");
    const trx = await strapi.db.connection.transaction();
    let result;
    try {
      await trx("products").where("document_id", busy.documentId).forUpdate().select("id");
      result = await run(supplier, site);
    } finally {
      await trx.rollback();
    }

    assert.equal(result.status, "ok");
    assert.deepEqual(
      result.apply.changes.map((change) => [change.productDocumentId, change.status, change.skipCode ?? null]),
      [
        [busy.documentId, "skipped", "product-busy"],
        [free.documentId, "applied", null],
      ]
    );
    assert.deepEqual(result.apply.warnings.map((warning) => warning.code), ["product-busy"]);
    assert.deepEqual(await prices(busy), [100, 100, 100, 100]);
    assert.deepEqual(await prices(free), [1000, 1000, 1000, 1000]);
    const text = formatMcpRunReport(result).join("\n");
    assert.match(text, /Змінено ціни \(1\)/);
    assert.match(text, new RegExp(`Не змінено \\(1\\):\\n• ціна, ${busy.name}: 100 → 1000 грн — пропущено, див\\. попередження`));
  });

  test("colour variants follow the supplier's colours from the crawl through the work list to every row", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    site.product("1501", { price: 3200, options: [{ name: "Червоний", id: "1" }, { name: "Синій", id: "2" }] });
    site.listing(path(), ["1501"]);
    await run(supplier, site, { mode: "report" });
    const item = await itemOf(supplier, "1501");
    const variant = async (colour, stock) => {
      const product = await fixtures.createProduct({ name: `Wing ${colour} ${sequence}`, ruName: `Винг ${colour}`, stock, price: 3200 });
      await linkProductToSupplierItem(strapi, { product: product.documentId, supplierItem: item.documentId, supplierOption: colour });
      return product;
    };
    const red = await variant(" червоний ", 0);
    const blue = await variant("Синій", 3);
    const green = await variant("Зелений", 4);
    assert.deepEqual((await run(supplier, site)).apply.changes.map((change) => [change.productDocumentId, change.field, change.to]), [
      [red.documentId, "numberOf", 10],
      [green.documentId, "numberOf", 0],
    ]);

    site.product("1501", { price: 3400, options: [{ name: "Червоний", id: "1" }] });
    const result = await run(supplier, site);

    const workList = await loadSupplierWorkList({ strapi, supplier: supplier.documentId, runAt: result.crawl.startedAt });
    assert.deepEqual(
      workList.products.map(({ documentId, rows: productRows, links }) => [documentId, productRows.length, links.map((entry) => [entry.item.externalId, entry.option])]),
      [
        [red.documentId, 4, [["1501", "червоний"]]],
        [blue.documentId, 4, [["1501", "Синій"]]],
        [green.documentId, 4, [["1501", "Зелений"]]],
      ]
    );
    assert.deepEqual(
      result.apply.changes.map((change) => [change.productDocumentId, change.field, change.from, change.to, change.reason, change.status]),
      [
        [red.documentId, "price", 3200, 3400, "price-changed", "applied"],
        [blue.documentId, "price", 3200, 3400, "price-changed", "applied"],
        [blue.documentId, "numberOf", 3, 0, "option-not-listed", "applied"],
        [green.documentId, "price", 3200, 3400, "price-changed", "applied"],
      ],
      "every colour of the model follows the model price, sold out or not"
    );
    assert.deepEqual(await stocks(red), [
      [10, 10],
      [10, 10],
      [10, 10],
      [10, 10],
    ]);
    assert.deepEqual(await stocks(blue), [
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
    ]);
    for (const product of [red, blue, green]) assert.deepEqual(await prices(product), [3400, 3400, 3400, 3400]);
    assert.match(formatMcpRunReport(result).join("\n"), new RegExp(`${blue.name} \\(Синій\\): 3 → 0 шт\\., кольору немає в постачальника`));
  });

  test("the gone section tells zeroed linked products from items we never sold", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    for (const id of ["1601", "1602", "1603", "1604", "1605", "1606"]) site.product(id, { price: 100 });
    site.listing(path(), ["1601", "1602", "1604", "1605", "1606"]);
    await run(supplier, site, { mode: "report" });
    const product = await createLinked(supplier, "1601", { stock: 4 });
    site.listing(path(), ["1604", "1605", "1606"]);
    await run(supplier, site);
    site.listing(path(), ["1603", "1604", "1605", "1606"]);

    const result = await run(supplier, site);

    assert.deepEqual(result.crawl.watches[0].goneItems.map((item) => item.externalId), ["1601", "1602"]);
    assert.deepEqual(
      result.apply.changes.map((change) => [change.productDocumentId, change.reason, change.status]),
      [[product.documentId, "supplier-gone", "applied"]]
    );
    const text = formatMcpRunReport(result).join("\n");
    assert.match(
      text,
      /Зникли в постачальника \(2\):\n• Кальян Hornet 1601 — https:\/\/supplier\.test\/1601_item\/ — наявність наших товарів обнулено\n• Кальян Hornet 1602 — https:\/\/supplier\.test\/1602_item\/ — не прив'язаний до наших товарів/
    );
  });
});
