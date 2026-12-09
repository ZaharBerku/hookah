import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import { PRODUCT_UID, createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";
import { BASE, createSite, fakeAdapter } from "./support/supplier-site.mjs";

const require = createRequire(import.meta.url);
const { runSupplier } = require("../src/supplier-watch/run.js");
const { allowedChanges, applyChanges, maxChangeShareOf, minChangeFloorOf, planChanges, safetyBlock } = require("../src/supplier-watch/apply.js");
const { loadSupplierWorkList } = require("../src/supplier-watch/work-list.js");
const { SUPPLIER_ITEM_UID, SUPPLIER_UID, SUPPLIER_WATCH_UID } = require("../src/supplier-watch/content-types.js");
const { formatRunReport } = require("../src/supplier-watch/report.js");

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

  const run = (supplier, site, options = {}) => {
    clock += 24 * 60 * 60 * 1000;
    return runSupplier({
      strapi,
      supplier: supplier.documentId,
      now,
      deps: { fetchText: site.fetchText, adapter: fakeAdapter, refresh },
      ...options,
    });
  };

  const itemOf = (supplier, externalId) =>
    strapi.db.query(SUPPLIER_ITEM_UID).findOne({ where: { supplier: { documentId: supplier.documentId }, externalId } });

  const link = async (supplier, externalId, product, { supplierOption = null, publish = true } = {}) => {
    const item = await itemOf(supplier, externalId);
    for (const locale of ["uk", "ru"]) {
      await strapi.documents(PRODUCT_UID).update({
        documentId: product.documentId,
        locale,
        data: { supplierItem: item.documentId, supplierOption },
        ...(publish ? { status: "published" } : {}),
      });
    }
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
    assert.equal(refreshCalls.length, 1);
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
    assert.equal(refreshCalls.length, 1);
    assert.equal((await supplierRow(supplier)).lastRunStatus, "partial");
  });

  test("a stock change made after the work list was read is not overwritten", async () => {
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

    const outcome = await applyChanges(strapi, plan);
    assert.equal(outcome.written, 0);
    assert.equal(plan.changes[0].status, "skipped");
    assert.equal(plan.changes[0].skipCode, "product-changed");
    assert.equal(outcome.warnings[0].code, "product-changed");
    assert.deepEqual(await stocks(product), [
      [1, 1],
      [1, 1],
      [1, 1],
      [1, 1],
    ]);

    refreshCalls = [];
    const next = await run(supplier, site);
    assert.deepEqual(
      next.apply.changes.map((change) => [change.field, change.from, change.to, change.status]),
      [["numberOf", 1, 0, "applied"]]
    );
    assert.deepEqual(await stocks(product), [
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
    ]);
    assert.equal(refreshCalls.length, 1);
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
      formatRunReport(result).some((line) => line.includes("Кальян Hornet 901") && line.includes("немає в лістингу")),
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
});
