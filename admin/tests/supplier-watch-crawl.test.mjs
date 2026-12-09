import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import { PRODUCT_UID, createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { HttpError } = require("../src/supplier-watch/http.js");
const { crawlSupplier } = require("../src/supplier-watch/crawl.js");
const {
  SUPPLIER_ITEM_UID,
  SUPPLIER_UID,
  SUPPLIER_WATCH_SETTINGS_UID,
  SUPPLIER_WATCH_UID,
} = require("../src/supplier-watch/content-types.js");

const BASE = "https://supplier.test/";
const PAGE_SIZE = 3;
const fixture = (name) => readFileSync(new URL(`./fixtures/supplier-watch/${name}`, import.meta.url), "utf8");

const fakeAdapter = {
  name: "fake",
  normalizeUrl: (raw, base = BASE) => new URL(raw, base).href,
  parseListing: (text, url) => {
    const page = JSON.parse(text);
    if (page.kind !== "listing") throw new Error(`not a listing page (${url})`);
    if (page.items.length === 0) throw new Error(`listing page has no product cards (${url})`);
    return { items: page.items, nextUrl: page.nextUrl, brands: page.brands ?? [] };
  },
  parseProduct: (text, url) => {
    const page = JSON.parse(text);
    if (page.kind !== "product") throw new Error(`not a product page (${url})`);
    return page.product;
  },
};

/** A supplier site served from memory: listings split into pages, product pages, and injected failures. */
const createSite = () => {
  const products = new Map();
  const listings = new Map();
  const failures = new Map();
  const requests = [];

  const productUrl = ({ externalId, slug }) => `${BASE}${slug ?? `${externalId}_item`}/`;
  const card = (product) => ({
    externalId: product.slug ? null : product.externalId,
    url: productUrl(product),
    name: product.name,
    price: product.price,
    inStock: product.inStock,
  });

  const site = {
    requests,
    product(externalId, fields = {}) {
      const current = products.get(externalId) ?? {
        externalId,
        name: `Кальян Hornet ${externalId}`,
        brand: "Hornet",
        model: `M${externalId}`,
        price: 1000,
        inStock: true,
        options: [],
        slug: null,
      };
      products.set(externalId, { ...current, ...fields });
      return productUrl(products.get(externalId));
    },
    listing(path, externalIds) {
      listings.set(path, externalIds);
    },
    fail(url, status = 500) {
      failures.set(url, status);
    },
    heal(url) {
      failures.delete(url);
    },
    pageUrl: (path, page) => `${BASE}${path}${page > 1 ? `?page=${page}` : ""}`,
    clearRequests() {
      requests.length = 0;
    },
    productRequests: () => requests.filter((url) => !/\/listing-/.test(url)),
    listingRequests: () => requests.filter((url) => /\/listing-/.test(url)),
    async fetchText(url) {
      requests.push(url);
      if (failures.has(url)) throw new HttpError(`HTTP ${failures.get(url)}`, { url, status: failures.get(url) });
      for (const [path, ids] of listings) {
        const pages = Math.max(1, Math.ceil(ids.length / PAGE_SIZE));
        for (let page = 1; page <= pages; page += 1) {
          if (url !== site.pageUrl(path, page)) continue;
          const items = ids.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map((id) => card(products.get(id)));
          const nextUrl = page < pages ? site.pageUrl(path, page + 1) : null;
          return { url, status: 200, text: JSON.stringify({ kind: "listing", items, nextUrl, brands: [{ name: "Hornet" }] }) };
        }
      }
      for (const product of products.values()) {
        if (productUrl(product) !== url) continue;
        const { slug, ...fields } = product;
        return { url, status: 200, text: JSON.stringify({ kind: "product", product: { ...fields, url } }) };
      }
      throw new HttpError("HTTP 404", { url, status: 404 });
    },
  };
  return site;
};

describe("supplier crawl on Strapi", { skip: SKIP_REASON }, () => {
  let app;
  let strapi;
  let fixtures;
  let clock = Date.parse("2026-12-01T03:00:00.000Z");
  let sequence = 0;
  const now = () => new Date(clock);
  const nextDay = () => {
    clock += 24 * 60 * 60 * 1000;
  };

  before(async () => {
    app = await startStrapi({ name: "supplier_watch_crawl" });
    strapi = app.strapi;
    fixtures = createOrderFixtures(strapi);
    await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).create({
      data: { bannedBrands: ["Hi-tech", "Amy"], bannedCategoryUrls: [`${BASE}listing-banned/`] },
    });
  });

  after(() => app?.stop());

  const setup = async ({ watches = [{}], adapter = "kalyanchik-opt" } = {}) => {
    sequence += 1;
    const supplier = await strapi.documents(SUPPLIER_UID).create({
      data: { name: `Supplier ${sequence}`, baseUrl: BASE, adapter },
    });
    const created = [];
    for (const [index, fields] of watches.entries()) {
      created.push(
        await strapi.documents(SUPPLIER_WATCH_UID).create({
          data: {
            supplier: supplier.documentId,
            title: `Watch ${sequence}.${index}`,
            listingUrl: `${BASE}listing-${sequence}-${index}/`,
            ...fields,
          },
        })
      );
    }
    return { supplier, watches: created, path: (index = 0) => `listing-${sequence}-${index}/` };
  };

  const crawl = (supplier, site, options = {}) => {
    nextDay();
    return crawlSupplier({ strapi, supplier: supplier.documentId, fetchText: site.fetchText, adapter: fakeAdapter, now, ...options });
  };

  const itemRows = (supplier) =>
    strapi.db.query(SUPPLIER_ITEM_UID).findMany({
      where: { supplier: { documentId: supplier.documentId } },
      populate: { watch: { select: ["documentId"] } },
      orderBy: { externalId: "asc" },
    });

  const itemOf = async (supplier, externalId) => (await itemRows(supplier)).find((row) => row.externalId === externalId);

  const withoutSeenAt = (rows) => rows.map(({ lastSeenAt, ...row }) => row);

  const linkProduct = async (supplier, externalId, { supplierOption = null } = {}) => {
    const item = await itemOf(supplier, externalId);
    const product = await fixtures.createProduct({ name: `Linked ${externalId} ${sequence}`, ruName: `Связан ${externalId}` });
    for (const locale of ["uk", "ru"]) {
      await strapi.documents(PRODUCT_UID).update({
        documentId: product.documentId,
        locale,
        data: { supplierItem: item.documentId, supplierOption },
        status: "published",
      });
    }
    return product;
  };

  const ids = (list) => list.map((item) => item.externalId).sort();
  const watchResult = (result, index = 0) => result.watches[index];

  test("the first run walks every listing page, stores the items and resolves listing cards without an id", async () => {
    const { supplier, watches, path } = await setup();
    const site = createSite();
    site.product("101");
    site.product("102", { price: 1200, options: [{ name: "Червоний", id: "1" }] });
    site.product("103", { slug: "kalyan-hornet-flash", name: "Кальян Hornet Flash" });
    site.product("104", { name: "Кальян Hi Tech Square", brand: "HiTech" });
    site.product("105", { name: "Кальян AMY Deluxe", brand: "AMY Deluxe", inStock: false });
    site.listing(path(), ["101", "102", "103", "104", "105"]);

    const result = await crawl(supplier, site);

    assert.equal(result.status, "ok");
    assert.equal(result.supplier.documentId, supplier.documentId);
    const run = watchResult(result);
    assert.equal(run.status, "ok");
    assert.equal(run.reason, null);
    assert.equal(run.watch.documentId, watches[0].documentId);
    assert.deepEqual(site.listingRequests(), [site.pageUrl(path(), 1), site.pageUrl(path(), 2)]);
    assert.equal(site.productRequests().length, 5);
    assert.deepEqual(run.counts, {
      listed: 5,
      listingPages: 2,
      productPages: 5,
      productPageErrors: 0,
      created: 5,
      updated: 0,
      unchanged: 0,
      missed: 0,
      gone: 0,
    });
    assert.deepEqual(ids(run.newItems), ["101", "102", "103"]);
    assert.deepEqual(ids(run.ignoredItems), ["104", "105"]);
    assert.deepEqual(
      run.ignoredItems.map((item) => item.reasons),
      [[{ code: "banned-brand", value: "Hi-tech" }], [{ code: "banned-brand", value: "Amy" }]]
    );
    assert.deepEqual(run.changedItems, []);
    assert.deepEqual(run.goneItems, []);
    assert.deepEqual(run.errors, []);

    const rows = await itemRows(supplier);
    assert.deepEqual(
      rows.map((row) => [row.externalId, row.state, row.url]),
      [
        ["101", "new", `${BASE}101_item/`],
        ["102", "new", `${BASE}102_item/`],
        ["103", "new", `${BASE}kalyan-hornet-flash/`],
        ["104", "ignored", `${BASE}104_item/`],
        ["105", "ignored", `${BASE}105_item/`],
      ]
    );
    const red = rows.find((row) => row.externalId === "102");
    assert.equal(Number(red.price), 1200);
    assert.equal(red.inStock, true);
    assert.deepEqual(red.options, [{ name: "Червоний", id: "1" }]);
    assert.equal(red.brand, "Hornet");
    assert.equal(red.model, "M102");
    assert.equal(red.missedRuns, 0);
    assert.equal(red.watch.documentId, watches[0].documentId);
    assert.equal(new Date(red.firstSeenAt).getTime(), clock);
    assert.equal(new Date(red.lastSeenAt).getTime(), clock);
  });

  test("re-running with no supplier changes writes no item data and skips product pages of unlinked items", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    for (const id of ["201", "202", "203"]) site.product(id);
    site.product("204", { slug: "kalyan-no-id" });
    site.listing(path(), ["201", "202", "203", "204"]);
    await crawl(supplier, site);
    await linkProduct(supplier, "202");
    const linking = watchResult(await crawl(supplier, site));
    assert.equal(linking.counts.updated, 1, "the newly linked item changes state once");
    assert.equal((await itemOf(supplier, "202")).state, "linked");
    const before = await itemRows(supplier);

    for (let rerun = 0; rerun < 2; rerun += 1) {
      site.clearRequests();
      const run = watchResult(await crawl(supplier, site));

      assert.equal(run.status, "ok");
      assert.deepEqual(site.productRequests(), [`${BASE}202_item/`], "only the linked item page is opened");
      for (const list of ["newItems", "changedItems", "ignoredItems", "returnedItems", "missedItems", "goneItems", "errors"]) {
        assert.deepEqual(run[list], [], list);
      }
      assert.equal(run.counts.created, 0);
      assert.equal(run.counts.updated, 0);
      assert.equal(run.counts.unchanged, 4);
      assert.deepEqual(ids(run.linkedItems), ["202"]);
      assert.equal(run.linkedItems[0].linkedProducts.length, 1);

      const after = await itemRows(supplier);
      assert.deepEqual(withoutSeenAt(after), withoutSeenAt(before), "only lastSeenAt moves");
      for (const row of after) assert.equal(new Date(row.lastSeenAt).getTime(), clock, row.externalId);
    }
  });

  test("price and stock changes of a linked item are stored and reported", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    site.product("301", { price: 1500 });
    site.product("302", { price: 800, inStock: true });
    site.product("303", { price: 900 });
    site.listing(path(), ["301", "302", "303"]);
    await crawl(supplier, site);
    await linkProduct(supplier, "301");
    await linkProduct(supplier, "302");

    site.product("301", { price: 1650 });
    site.product("302", { inStock: false });
    site.product("303", { price: 950 });
    const result = await crawl(supplier, site);

    const run = watchResult(result);
    assert.deepEqual(
      run.changedItems.map((item) => [item.externalId, item.changes]),
      [
        ["301", { price: { from: 1500, to: 1650 } }],
        ["302", { inStock: { from: true, to: false } }],
        ["303", { price: { from: 900, to: 950 } }],
      ]
    );
    assert.deepEqual(ids(run.linkedItems), ["301", "302"]);
    const stored = await itemOf(supplier, "301");
    assert.equal(Number(stored.price), 1650);
    assert.equal(stored.state, "linked");
    assert.deepEqual(stored.lastChange.fields, { price: { from: 1500, to: 1650 } });
    assert.deepEqual(stored.lastChange.state, { from: "new", to: "linked" });
    assert.equal((await itemOf(supplier, "302")).inStock, false);
    assert.equal(Number((await itemOf(supplier, "303")).price), 950, "a changed listing price makes an unlinked item reload");
  });

  test("colours that disappear from the product page are stored", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    const red = { name: "Червоний", id: "1" };
    const black = { name: "Чорний", id: "2" };
    site.product("351", { options: [red, black] });
    site.listing(path(), ["351"]);
    await crawl(supplier, site);
    await linkProduct(supplier, "351", { supplierOption: "Червоний" });

    site.product("351", { options: [black] });
    const run = watchResult(await crawl(supplier, site));

    assert.deepEqual(run.changedItems[0].changes, { options: { from: [red, black], to: [black] } });
    assert.deepEqual((await itemOf(supplier, "351")).options, [black]);

    site.product("351", { options: [black, red] });
    const reordered = watchResult(await crawl(supplier, site));
    assert.deepEqual(reordered.changedItems[0].changes.options.to, [black, red]);
    site.product("351", { options: [red, black] });
    assert.deepEqual(watchResult(await crawl(supplier, site)).changedItems, [], "option order alone is not a change");
  });

  test("an item absent once is missed, absent twice is gone, and back again is returned", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    for (const id of ["401", "402", "403"]) site.product(id);
    site.listing(path(), ["401", "402", "403"]);
    await crawl(supplier, site);
    await linkProduct(supplier, "402");

    site.listing(path(), ["401", "403"]);
    const once = watchResult(await crawl(supplier, site));
    assert.deepEqual(ids(once.missedItems), ["402"]);
    assert.deepEqual(once.goneItems, []);
    assert.equal(once.counts.missed, 1);
    let stored = await itemOf(supplier, "402");
    assert.equal(stored.missedRuns, 1);
    assert.equal(stored.state, "new");

    const twice = watchResult(await crawl(supplier, site));
    assert.deepEqual(ids(twice.goneItems), ["402"]);
    assert.deepEqual(twice.goneItems[0].linkedProducts.length, 1);
    assert.equal(twice.counts.gone, 1);
    stored = await itemOf(supplier, "402");
    assert.equal(stored.state, "gone");
    assert.equal(stored.missedRuns, 2);
    assert.deepEqual(stored.lastChange.state, { from: "new", to: "gone" });

    const third = watchResult(await crawl(supplier, site));
    assert.deepEqual(third.goneItems, [], "a gone item is reported once");
    assert.equal((await itemOf(supplier, "402")).missedRuns, 2);

    site.listing(path(), ["401", "402", "403"]);
    const back = watchResult(await crawl(supplier, site));
    assert.deepEqual(ids(back.returnedItems), ["402"]);
    stored = await itemOf(supplier, "402");
    assert.equal(stored.state, "linked");
    assert.equal(stored.missedRuns, 0);
  });

  test("an item seen in one run between two absences is not gone", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    for (const id of ["451", "452"]) site.product(id);
    site.listing(path(), ["451", "452"]);
    await crawl(supplier, site);
    site.listing(path(), ["451"]);
    await crawl(supplier, site);
    site.listing(path(), ["451", "452"]);
    await crawl(supplier, site);
    assert.equal((await itemOf(supplier, "452")).missedRuns, 0);
    site.listing(path(), ["451"]);
    const run = watchResult(await crawl(supplier, site));
    assert.deepEqual(ids(run.missedItems), ["452"]);
    assert.equal((await itemOf(supplier, "452")).state, "new");
  });

  test("a failed listing page fails the watch and changes nothing for it", async () => {
    const { supplier, path } = await setup({ watches: [{}, {}] });
    const site = createSite();
    for (const id of ["501", "502", "503", "504", "505"]) site.product(id);
    site.product("506");
    site.listing(path(0), ["501", "502", "503", "504", "505"]);
    site.listing(path(1), ["506"]);
    await crawl(supplier, site);
    await crawl(supplier, site);

    site.listing(path(0), ["501", "502", "503", "504"]);
    site.product("501", { price: 9999 });
    site.fail(site.pageUrl(path(0), 2));
    site.product("507");
    site.listing(path(1), ["507"]);
    const before = await itemRows(supplier);
    site.clearRequests();

    const result = await crawl(supplier, site);

    assert.equal(result.status, "partial");
    const failed = watchResult(result, 0);
    assert.equal(failed.status, "failed");
    assert.equal(failed.reason.code, "listing-error");
    assert.equal(failed.reason.url, site.pageUrl(path(0), 2));
    assert.equal(failed.reason.status, 500);
    assert.deepEqual(failed.newItems, []);
    assert.deepEqual(failed.missedItems, []);
    assert.equal(failed.counts.created, 0);
    assert.ok(!site.productRequests().includes(`${BASE}501_item/`), "no product page is opened for a failed watch");

    const ok = watchResult(result, 1);
    assert.equal(ok.status, "ok");
    assert.deepEqual(ids(ok.newItems), ["507"]);
    assert.deepEqual(ids(ok.missedItems), ["506"]);

    const after = await itemRows(supplier);
    const untouched = (rows) => rows.filter((row) => !["506", "507"].includes(row.externalId));
    assert.deepEqual(untouched(after), untouched(before), "items of the failed watch keep every field, lastSeenAt included");

    site.heal(site.pageUrl(path(0), 2));
    const allFailed = await crawl(supplier, { ...site, fetchText: async (url) => { throw new HttpError("HTTP 503", { url, status: 503 }); } });
    assert.equal(allFailed.status, "failed");
    assert.ok(allFailed.watches.every((run) => run.status === "failed"));
  });

  test("an item listed by two watches is missed only when no watch of the run lists it", async () => {
    const { supplier, watches, path } = await setup({ watches: [{}, {}] });
    const site = createSite();
    for (const id of ["551", "552", "553"]) site.product(id);
    site.listing(path(0), ["551", "552"]);
    site.listing(path(1), ["552", "553"]);
    const first = await crawl(supplier, site);
    assert.deepEqual(ids(watchResult(first, 0).newItems), ["551", "552"]);
    assert.deepEqual(ids(watchResult(first, 1).newItems), ["553"]);
    assert.equal((await itemOf(supplier, "552")).watch.documentId, watches[0].documentId);

    site.listing(path(0), ["551", "553"]);
    for (let run = 0; run < 2; run += 1) {
      const result = await crawl(supplier, site);
      assert.ok(result.watches.every((watch) => watch.missedItems.length === 0 && watch.goneItems.length === 0));
    }
    assert.equal((await itemOf(supplier, "552")).state, "new");

    await strapi.documents(SUPPLIER_WATCH_UID).update({ documentId: watches[0].documentId, data: { enabled: false } });
    site.listing(path(1), ["551", "552", "553"]);
    const reassigned = await crawl(supplier, site);
    assert.equal(reassigned.watches.length, 1);
    assert.equal((await itemOf(supplier, "551")).watch.documentId, watches[1].documentId, "items of a disabled watch move to the watch that lists them");
  });

  test("a listing that shrank below half of the previous run fails the watch", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    const all = ["601", "602", "603", "604", "605", "606"];
    for (const id of all) site.product(id);
    site.listing(path(), all);
    await crawl(supplier, site);
    const before = await itemRows(supplier);

    site.listing(path(), ["601", "602"]);
    const shrunk = watchResult(await crawl(supplier, site));
    assert.equal(shrunk.status, "failed");
    assert.equal(shrunk.reason.code, "listing-shrank");
    assert.match(shrunk.reason.message, /2 items, the previous successful run saw 6/);
    assert.deepEqual(await itemRows(supplier), before);

    site.listing(path(), ["601", "602", "603"]);
    const half = watchResult(await crawl(supplier, site));
    assert.equal(half.status, "ok", "exactly half is still a successful run");
    assert.deepEqual(ids(half.missedItems), ["604", "605", "606"]);
  });

  test("a page after the last listing page is never requested and an empty listing fails", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    for (const id of ["651", "652", "653"]) site.product(id);
    site.listing(path(), ["651", "652", "653"]);
    await crawl(supplier, site);
    assert.deepEqual(site.listingRequests(), [site.pageUrl(path(), 1)]);

    site.listing(path(), []);
    const empty = watchResult(await crawl(supplier, site));
    assert.equal(empty.status, "failed");
    assert.equal(empty.reason.code, "listing-error");
    assert.match(empty.reason.message, /no product cards/);
  });

  test("a failed product page keeps the stored data of the item", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    site.product("701", { price: 1500, options: [{ name: "Чорний", id: "2" }] });
    site.product("702", { slug: "new-without-id" });
    site.listing(path(), ["701"]);
    await crawl(supplier, site);
    await linkProduct(supplier, "701");

    site.product("701", { price: 1700, inStock: false });
    site.fail(`${BASE}701_item/`);
    site.listing(path(), ["701", "702"]);
    site.fail(`${BASE}new-without-id/`, 404);
    const run = watchResult(await crawl(supplier, site));

    assert.equal(run.status, "ok");
    assert.equal(run.counts.productPageErrors, 2);
    assert.deepEqual(
      run.errors.map(({ code, url, externalId, status }) => [code, url, externalId, status]),
      [
        ["product-page", `${BASE}701_item/`, "701", 500],
        ["product-page", `${BASE}new-without-id/`, null, 404],
      ]
    );
    assert.deepEqual(run.changedItems, []);
    const after = await itemOf(supplier, "701");
    assert.equal(Number(after.price), 1500);
    assert.equal(after.inStock, true);
    assert.deepEqual(after.options, [{ name: "Чорний", id: "2" }]);
    assert.equal(after.missedRuns, 0);
    assert.equal(new Date(after.lastSeenAt).getTime(), clock);
    assert.equal(after.state, "linked");
    assert.equal((await itemRows(supplier)).length, 1, "an item without a resolvable id is not stored");
  });

  test("a listing card without an id that resolves to a known item updates its URL", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    site.product("801");
    site.listing(path(), ["801"]);
    await crawl(supplier, site);

    site.product("801", { slug: "kalyan-renamed" });
    const run = watchResult(await crawl(supplier, site));

    assert.equal(run.counts.created, 0);
    assert.deepEqual(run.changedItems[0].changes, { url: { from: `${BASE}801_item/`, to: `${BASE}kalyan-renamed/` } });
    const rows = await itemRows(supplier);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].url, `${BASE}kalyan-renamed/`);

    site.clearRequests();
    await crawl(supplier, site);
    assert.deepEqual(site.productRequests(), [], "the stored URL now matches the card without an id");
  });

  test("eligibility follows the watch rules and is re-checked for rule-ignored items only", async () => {
    const { supplier, watches, path } = await setup({ watches: [{ requireInStock: true, excludeBrands: ["Tiaga"] }] });
    const site = createSite();
    site.product("901", { inStock: false });
    site.product("902", { name: "Чаша Tiaga", brand: "TIAGA" });
    site.product("903");
    site.listing(path(), ["901", "902", "903"]);
    const first = watchResult(await crawl(supplier, site));
    assert.deepEqual(ids(first.newItems), ["903"]);
    assert.deepEqual(
      first.ignoredItems.map((item) => [item.externalId, item.reasons.map((reason) => reason.code)]),
      [
        ["901", ["out-of-stock"]],
        ["902", ["brand-excluded"]],
      ]
    );

    const manual = await itemOf(supplier, "903");
    await strapi.documents(SUPPLIER_ITEM_UID).update({ documentId: manual.documentId, data: { state: "ignored", lastChange: null } });

    site.product("901", { inStock: true });
    await strapi.documents(SUPPLIER_WATCH_UID).update({ documentId: watches[0].documentId, data: { excludeBrands: [] } });
    const second = watchResult(await crawl(supplier, site));
    assert.deepEqual(ids(second.newItems), ["901", "902"]);
    assert.deepEqual(second.ignoredItems, []);
    assert.equal((await itemOf(supplier, "903")).state, "ignored", "an item ignored by a person stays ignored");
  });

  test("an in-stock-only brand from the settings is ignored while out of stock", async () => {
    const settings = await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).findFirst();
    await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).update({
      documentId: settings.documentId,
      data: { inStockOnlyBrands: ["Yahya"] },
    });
    try {
      const { supplier, path } = await setup();
      const site = createSite();
      site.product("951", { name: "Кальян Yahya Mini", brand: "YAHYA", inStock: false });
      site.product("952", { name: "Кальян Yahya Maxi", brand: "YAHYA" });
      site.product("953", { inStock: false });
      site.listing(path(), ["951", "952", "953"]);
      const first = watchResult(await crawl(supplier, site));
      assert.deepEqual(ids(first.newItems), ["952", "953"]);
      assert.deepEqual(
        first.ignoredItems.map((item) => [item.externalId, item.reasons]),
        [["951", [{ code: "brand-in-stock-only", value: "Yahya" }]]]
      );

      site.product("951", { inStock: true });
      const second = watchResult(await crawl(supplier, site));
      assert.deepEqual(ids(second.newItems), ["951"]);
    } finally {
      await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).update({
        documentId: settings.documentId,
        data: { inStockOnlyBrands: null },
      });
    }
  });

  test("the real adapter resolves a card without an id from its product page", async () => {
    const { supplier } = await setup({
      watches: [{ listingUrl: "https://opt.kalyanchik.ua/kaljany/kalny-hornet/" }],
    });
    const listingUrl = "https://opt.kalyanchik.ua/kaljany/kalny-hornet/";
    const ecoUrl = "https://opt.kalyanchik.ua/10238_kalyan_hornet_eco_01/";
    const flashUrl = "https://opt.kalyanchik.ua/kalyan-hornet-flash/";
    const eco = fixture("product-no-options.html");
    const flash = eco
      .replaceAll("10238_kalyan_hornet_eco_01/", "kalyan-hornet-flash/")
      .replace('name="product_id" value="10238"', 'name="product_id" value="10243"')
      .replaceAll("Кальян Hornet ECO 01 оптом - 21653", "Кальян Hornet Flash оптом - 21656")
      .replace("<span>1500 грн </span>", "<span>2100 грн </span>");
    const pages = new Map([
      [listingUrl, fixture("listing-brand-single-page.html")],
      [ecoUrl, eco],
      [flashUrl, flash],
    ]);
    const requests = [];
    const fetchText = async (url) => {
      requests.push(url);
      if (!pages.has(url)) throw new HttpError("HTTP 404", { url, status: 404 });
      return { url, status: 200, text: pages.get(url) };
    };

    nextDay();
    const result = await crawlSupplier({ strapi, supplier: supplier.documentId, fetchText, now });

    const run = watchResult(result);
    assert.equal(run.status, "ok");
    assert.equal(run.counts.listed, 19);
    assert.equal(run.counts.listingPages, 1);
    assert.equal(run.counts.productPageErrors, 17);
    assert.deepEqual(ids(run.newItems), ["10238", "10243"]);
    const flashItem = await itemOf(supplier, "10243");
    assert.equal(flashItem.url, flashUrl);
    assert.equal(flashItem.name, "Кальян Hornet Flash");
    assert.equal(flashItem.brand, "Hornet");
    assert.equal(Number(flashItem.price), 2100);

    requests.length = 0;
    nextDay();
    await crawlSupplier({ strapi, supplier: supplier.documentId, fetchText, now });
    assert.ok(!requests.includes(flashUrl), "a known card without an id is matched by its URL");
    assert.ok(!requests.includes(ecoUrl));
    assert.equal(requests.filter((url) => url !== listingUrl).length, 17, "only the unresolved cards are retried");
  });
});
