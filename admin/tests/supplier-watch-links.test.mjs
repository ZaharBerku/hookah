import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import { PRODUCT_UID, createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";
import { BASE, createSite, fakeAdapter } from "./support/supplier-site.mjs";

const require = createRequire(import.meta.url);
const { runSupplier } = require("../src/supplier-watch/run.js");
const { linkProductToSupplierItem, unlinkProductFromSupplierItem } = require("../src/supplier-watch/link.js");
const {
  MARKER,
  bootSupplierLinks,
  ensureSupplierLinksMigrated,
  migrateLegacySupplierLinks,
  pendingLinkProblems,
} = require("../src/supplier-watch/migrate-links.js");
const { runAndReport } = require("../src/supplier-watch/run.js");
const kalyanchikAdapter = require("../src/supplier-watch/adapters/kalyanchik-opt.js");
const { formatRunReport } = require("../src/supplier-watch/report.js");
const { formatMcpRunReport } = require("../src/supplier-watch/mcp-report.js");
const { SUPPLIER_ITEM_UID, SUPPLIER_LINK_UID, SUPPLIER_UID, SUPPLIER_WATCH_UID } = require("../src/supplier-watch/content-types.js");

const DAY = 24 * 60 * 60 * 1000;

describe("supplier links on Strapi", { skip: SKIP_REASON }, () => {
  let app;
  let strapi;
  let fixtures;
  let sequence = 0;
  let clock = Date.parse("2026-12-01T03:00:00.000Z");
  const now = () => new Date(clock);
  const refresh = async () => ({ ok: true, status: 200 });

  const failOnLinkOf = new Set();

  before(async () => {
    app = await startStrapi({ name: "supplier_watch_links" });
    strapi = app.strapi;
    fixtures = createOrderFixtures(strapi);
    strapi.documents.use(async (context, next) => {
      if (context.uid === SUPPLIER_LINK_UID && context.action === "create" && failOnLinkOf.has(context.params?.data?.product)) {
        throw new Error("injected failure");
      }
      return next();
    });
  });

  after(() => app?.stop());

  const createSupplier = (name, fields = {}) =>
    strapi.documents(SUPPLIER_UID).create({ data: { name, baseUrl: BASE, adapter: "kalyanchik-opt", enabled: true, mode: "apply", maxChangeShare: 1, ...fields } });

  const createItem = (supplier, externalId, fields = {}) =>
    strapi.documents(SUPPLIER_ITEM_UID).create({ data: { supplier: supplier.documentId, externalId, name: `Item ${externalId}`, ...fields } });

  const linksOf = async (product) =>
    (
      await strapi.db.query(SUPPLIER_LINK_UID).findMany({
        where: { product: product.documentId },
        populate: { supplierItem: { select: ["documentId"] } },
        orderBy: { id: "asc" },
      })
    ).map((row) => [row.supplierItem?.documentId ?? null, row.supplierOption ?? null]);

  const legacyOf = async (product) =>
    (
      await strapi.db.query(PRODUCT_UID).findMany({
        select: ["supplierOption"],
        where: { documentId: product.documentId },
        populate: { supplierItem: { select: ["documentId"] } },
        orderBy: { id: "asc" },
      })
    ).map((row) => [row.supplierItem?.documentId ?? null, row.supplierOption ?? null]);

  const setLegacy = async (product, item, supplierOption, locales = ["uk", "ru"]) => {
    for (const locale of locales) {
      await strapi.documents(PRODUCT_UID).update({
        documentId: product.documentId,
        locale,
        data: { supplierItem: item ? item.documentId : null, supplierOption },
        status: "published",
      });
    }
  };

  describe("the migration of the legacy product fields", () => {
    test("turns every legacy-linked product into one link, once, and leaves conflicts alone", async () => {
      sequence += 1;
      const supplier = await createSupplier(`Legacy ${sequence}`, { enabled: false, mode: "report" });
      const [red, blue, plain] = [await createItem(supplier, "l1"), await createItem(supplier, "l2"), await createItem(supplier, "l3")];

      const full = await fixtures.createProduct({ name: "Legacy full", ruName: "Полный" });
      await setLegacy(full, red, " Червоний ");
      const partly = await fixtures.createProduct({ name: "Legacy partly", ruName: "Частично" });
      await setLegacy(partly, plain, null, ["uk"]);
      const twoItems = await fixtures.createProduct({ name: "Legacy two items", ruName: "Два" });
      await setLegacy(twoItems, red, null, ["uk"]);
      await setLegacy(twoItems, blue, null, ["ru"]);
      const twoColours = await fixtures.createProduct({ name: "Legacy two colours", ruName: "Два цвета" });
      await setLegacy(twoColours, blue, "Синій", ["uk"]);
      await setLegacy(twoColours, blue, "Червоний", ["ru"]);
      const draftOnly = await fixtures.createProduct({ name: "Legacy draft", ruName: "Черновик", publish: false });
      for (const locale of ["uk", "ru"]) {
        await strapi.documents(PRODUCT_UID).update({ documentId: draftOnly.documentId, locale, data: { supplierItem: blue.documentId, supplierOption: "Синій" } });
      }
      const alreadyLinked = await fixtures.createProduct({ name: "Legacy linked", ruName: "Связан" });
      await setLegacy(alreadyLinked, plain, null);
      await linkProductToSupplierItem(strapi, { product: alreadyLinked.documentId, supplierItem: plain.documentId, supplierOption: "Kept" });

      const rows = await fixtures.products().whereIn("document_id", [full.documentId, partly.documentId]).select("document_id", "locale", "published_at");
      assert.equal(rows.filter((row) => row.document_id === full.documentId).length, 4, "uk and ru, draft and published");
      assert.equal(rows.filter((row) => row.document_id === partly.documentId).length, 4);

      const first = await migrateLegacySupplierLinks(strapi);

      assert.deepEqual(await linksOf(full), [[red.documentId, "Червоний"]]);
      assert.deepEqual(await linksOf(partly), [[plain.documentId, null]], "a product linked on some rows only is linked as a whole");
      assert.deepEqual(await linksOf(draftOnly), [[blue.documentId, "Синій"]]);
      assert.deepEqual(await linksOf(alreadyLinked), [[plain.documentId, "Kept"]], "an existing link is never changed");
      assert.deepEqual(await linksOf(twoItems), []);
      assert.deepEqual(await linksOf(twoColours), []);
      assert.deepEqual(
        first.conflicts.map((conflict) => [conflict.product, conflict.code]).sort(),
        [
          [twoColours.documentId, "different-options"],
          [twoItems.documentId, "different-items"],
        ].sort()
      );
      assert.deepEqual([first.created, first.kept], [3, 1]);
      assert.deepEqual(first.partial, [partly.documentId]);

      const legacy = await fixtures.products().where("document_id", full.documentId).select("supplier_option");
      assert.deepEqual(legacy.map((row) => row.supplier_option), ["Червоний", "Червоний", "Червоний", "Червоний"].map((value) => ` ${value} `), "the legacy fields stay for a rollback");

      const second = await migrateLegacySupplierLinks(strapi);
      assert.deepEqual([second.created, second.kept], [0, 4], "running again changes nothing");
      assert.deepEqual(await linksOf(full), [[red.documentId, "Червоний"]]);
    });

    test("runs at start until it has finished once, and again when a rollback emptied the links", async () => {
      const store = strapi.store(MARKER);
      assert.equal((await store.get({ key: MARKER.key })).version, 1, "the boot migration left its marker");
      const supplier = await createSupplier("Legacy boot", { enabled: false, mode: "report" });
      const item = await createItem(supplier, "b1");
      const product = await fixtures.createProduct({ name: "Legacy boot", ruName: "Загрузка" });
      await setLegacy(product, item, null);

      assert.equal(await ensureSupplierLinksMigrated(strapi), null, "finished before and links exist: nothing runs");
      assert.deepEqual(await linksOf(product), []);

      await store.delete({ key: MARKER.key });
      const resumed = await ensureSupplierLinksMigrated(strapi);
      assert.ok(resumed.created >= 1, "an unfinished migration runs again");
      assert.deepEqual(await linksOf(product), [[item.documentId, null]]);

      const kept = await fixtures.createProduct({ name: "Legacy kept", ruName: "Остался" });
      await linkProductToSupplierItem(strapi, { product: kept.documentId, supplierItem: item.documentId, supplierOption: "Синій" });
      await unlinkProductFromSupplierItem(strapi, { product: product.documentId, supplierItem: item.documentId });
      assert.equal(await ensureSupplierLinksMigrated(strapi), null, "an unlink is not undone while other links exist");
      assert.deepEqual(await linksOf(product), []);
      assert.deepEqual(await legacyOf(product), [[null, null], [null, null], [null, null], [null, null]], "the unlink cleared the legacy fields");

      await strapi.db.query(SUPPLIER_LINK_UID).deleteMany({});
      const refilled = await ensureSupplierLinksMigrated(strapi);
      assert.ok(refilled.created >= 1);
      assert.deepEqual(await linksOf(kept), [[item.documentId, "Синій"]], "an emptied table is refilled from the legacy fields");
      assert.deepEqual(await linksOf(product), [], "a removed link does not come back");
    });

    test("the legacy fields mirror the best-ranked link while links are added and removed", async () => {
      sequence += 1;
      const main = await createSupplier(`Mirror main ${sequence}`, { enabled: false, mode: "report", priority: 1 });
      const second = await createSupplier(`Mirror second ${sequence}`, { enabled: false, mode: "report", priority: 2 });
      const [mainItem, secondItem] = [await createItem(main, `m${sequence}`), await createItem(second, `s${sequence}`)];
      const product = await fixtures.createProduct({ name: "Mirror", ruName: "Зеркало" });
      const everyRow = (value) => [value, value, value, value];

      await linkProductToSupplierItem(strapi, { product: product.documentId, supplierItem: secondItem.documentId, supplierOption: "Red" });
      assert.deepEqual(await legacyOf(product), everyRow([secondItem.documentId, "Red"]), "a single link is written to every row");
      await linkProductToSupplierItem(strapi, { product: product.documentId, supplierItem: mainItem.documentId, supplierOption: "Червоний" });
      assert.deepEqual(await legacyOf(product), everyRow([mainItem.documentId, "Червоний"]), "several links: the best-ranked supplier's");
      await linkProductToSupplierItem(strapi, { product: product.documentId, supplierItem: secondItem.documentId, supplierOption: "Blue" });
      assert.deepEqual(await legacyOf(product), everyRow([mainItem.documentId, "Червоний"]));
      await unlinkProductFromSupplierItem(strapi, { product: product.documentId, supplierItem: mainItem.documentId });
      assert.deepEqual(await legacyOf(product), everyRow([secondItem.documentId, "Blue"]), "the remaining link takes over");
      await unlinkProductFromSupplierItem(strapi, { product: product.documentId, supplierItem: secondItem.documentId });
      assert.deepEqual(await legacyOf(product), everyRow([null, null]));
    });

    test("a duplicated product starts without the original's legacy link", async () => {
      sequence += 1;
      const supplier = await createSupplier(`Clone ${sequence}`, { enabled: false, mode: "report" });
      const item = await createItem(supplier, `c${sequence}`);
      const product = await fixtures.createProduct({ name: "Clone source", ruName: "Источник" });
      await linkProductToSupplierItem(strapi, { product: product.documentId, supplierItem: item.documentId, supplierOption: "Red" });
      const copy = await strapi.documents("api::product.product").clone({ documentId: product.documentId, locale: "uk", data: {} });
      const copyId = copy?.documentId ?? copy?.entries?.[0]?.documentId;
      assert.ok(copyId, "the clone has a document");
      const rowsOfCopy = await strapi.db.query("api::product.product").findMany({
        select: ["id", "supplierOption"],
        where: { documentId: copyId },
        populate: { supplierItem: { select: ["id"] } },
      });
      assert.ok(rowsOfCopy.length > 0);
      assert.ok(rowsOfCopy.every((row) => row.supplierItem === null && row.supplierOption === null));
      assert.deepEqual(await legacyOf(product), [[item.documentId, "Red"], [item.documentId, "Red"], [item.documentId, "Red"], [item.documentId, "Red"]]);
    });

    test("a product that fails to migrate does not stop the others and is reported once", async () => {
      sequence += 1;
      const supplier = await createSupplier(`Legacy fail ${sequence}`, { enabled: true, mode: "report" });
      const item = await createItem(supplier, `f${sequence}`);
      const failing = await fixtures.createProduct({ name: "Legacy failing", ruName: "Сбой" });
      const fine = await fixtures.createProduct({ name: "Legacy fine", ruName: "Норм" });
      await setLegacy(failing, item, null);
      await setLegacy(fine, item, null);
      await strapi.db.query(SUPPLIER_LINK_UID).deleteMany({ where: { product: { $in: [failing.documentId, fine.documentId] } } });
      await strapi.store(MARKER).delete({ key: MARKER.key });
      failOnLinkOf.add(failing.documentId);
      const lockService = strapi.plugin("content-manager").service("content-types");
      const findConfiguration = lockService.findConfiguration;
      lockService.findConfiguration = async () => {
        throw new Error("layout store is down");
      };
      let result;
      try {
        result = await bootSupplierLinks(strapi);
      } finally {
        failOnLinkOf.delete(failing.documentId);
        lockService.findConfiguration = findConfiguration;
      }

      assert.ok(result, "a failing lock does not skip the migration");
      assert.deepEqual(await linksOf(fine), [[item.documentId, null]]);
      assert.deepEqual(await linksOf(failing), []);
      assert.deepEqual(result.failures.map((failure) => [failure.product, failure.code]), [[failing.documentId, "migration-error"]]);
      const pending = await pendingLinkProblems(strapi);
      assert.ok(pending.some((problem) => problem.product === failing.documentId && /injected failure/.test(problem.message)));

      const sent = [];
      const deps = {
        sendReport: async ({ result: report }) => {
          sent.push(formatRunReport(report).join("\n"));
          return { sent: true };
        },
        fetchText: async () => {
          throw new Error("offline");
        },
        adapter: fakeAdapter,
        refresh,
      };
      await runAndReport({ strapi, supplier: supplier.documentId, mode: "report", deps });
      assert.match(sent[0], /Legacy failing: помилка запису — прив'яжіть вручну/);
      assert.deepEqual(await pendingLinkProblems(strapi), [], "named once, then cleared");
      await runAndReport({ strapi, supplier: supplier.documentId, mode: "report", deps });
      assert.doesNotMatch(sent[1], /не вдалося перенести/);
    });
  });

  describe("runs across two suppliers", () => {
    let site;
    let kalyanchik;
    let storm;

    const run = (supplier, options = {}) => {
      clock += DAY;
      return runSupplier({ strapi, supplier: supplier.documentId, now, deps: { fetchText: site.fetchText, adapter: fakeAdapter, refresh }, ...options });
    };

    const itemOf = (supplier, externalId) =>
      strapi.db.query(SUPPLIER_ITEM_UID).findOne({ where: { supplier: { documentId: supplier.documentId }, externalId } });

    const rowsOf = (product) =>
      fixtures.products().where("document_id", product.documentId).orderBy("id").select("price", "number_of");
    const stocks = async (product) => (await rowsOf(product)).map((row) => Number(row.number_of));
    const prices = async (product) => (await rowsOf(product)).map((row) => Number(row.price));
    const setStock = (product, stock) => fixtures.products().where("document_id", product.documentId).update({ number_of: stock, stock_base: stock });

    const linkTo = async (product, supplier, externalId, supplierOption = null) =>
      linkProductToSupplierItem(strapi, { product: product.documentId, supplierItem: (await itemOf(supplier, externalId)).documentId, supplierOption });

    const summary = (result) =>
      result.apply.changes.map((change) => [change.productName, change.field, change.from, change.to, change.reason, change.sources.map((source) => source.supplierName), change.status]);

    before(async () => {
      site = createSite();
      kalyanchik = await createSupplier("Kalyanchik", { priority: 1 });
      storm = await createSupplier("Storm Hookah", { priority: 2 });
      await strapi.documents(SUPPLIER_WATCH_UID).create({ data: { supplier: kalyanchik.documentId, title: "K", listingUrl: `${BASE}kal/` } });
      await strapi.documents(SUPPLIER_WATCH_UID).create({ data: { supplier: storm.documentId, title: "S", listingUrl: `${BASE}storm/` } });
      for (const id of ["k1", "k2", "k3"]) site.product(id, { price: 2000 });
      for (const id of ["s1", "s2", "s3"]) site.product(id, { price: 2100 });
      site.listing("kal/", ["k1", "k2", "k3"]);
      site.listing("storm/", ["s1", "s2", "s3"]);
      assert.equal((await run(kalyanchik)).status, "ok");
      assert.equal((await run(storm)).status, "ok");
    });

    test("stock and price are decided across both suppliers, by either supplier's run", async () => {
      const both = await fixtures.createProduct({ name: "Aroma both", ruName: "Арома", stock: 0, price: 1000 });
      const kalOnly = await fixtures.createProduct({ name: "Gramm kal", ruName: "Грамм", stock: 2, price: 2000 });
      const stormOnly = await fixtures.createProduct({ name: "Totem storm", ruName: "Тотем", stock: 2, price: 2100 });
      await linkTo(both, kalyanchik, "k1");
      await linkTo(both, storm, "s1");
      await linkTo(kalOnly, kalyanchik, "k2");
      await linkTo(stormOnly, storm, "s2");
      site.product("k1", { inStock: false });

      const kalRun = await run(kalyanchik);
      assert.equal(kalRun.status, "ok");
      assert.deepEqual(summary(kalRun), [
        ["Aroma both", "price", 1000, 2100, "price-changed", ["Storm Hookah"], "applied"],
        ["Aroma both", "numberOf", 0, 10, "supplier-in-stock", ["Storm Hookah"], "applied"],
      ], "Kalyanchik's run uses Storm's fresh data: the in-stock lower-priority supplier sets the price while the main one is out");
      assert.equal(kalRun.apply.linkedProducts, 2, "the safety valve counts the products linked to this supplier");
      assert.equal(kalRun.apply.changedProducts, 1);
      assert.equal(kalRun.apply.multiSupplierProducts, 1);
      assert.deepEqual(await stocks(both), [10, 10, 10, 10]);
      assert.deepEqual(await prices(both), [2100, 2100, 2100, 2100]);
      const text = formatMcpRunReport(kalRun).join("\n");
      assert.match(text, /• Aroma both: 1000 → 2100 грн, за даними Storm Hookah/);
      assert.match(text, /• Aroma both: 0 → 10 шт\., є в постачальника, за даними Storm Hookah/);
      const stored = await strapi.db.query(SUPPLIER_UID).findOne({ where: { documentId: kalyanchik.documentId } });
      assert.equal(stored.lastRunSummary.multiSupplierProducts, 1);
      assert.equal(stored.lastRunSummary.decidedByOtherSupplier, 2);

      const stormRun = await run(storm);
      assert.deepEqual(stormRun.apply.changes, []);
      assert.equal(stormRun.apply.linkedProducts, 2);

      site.product("k1", { inStock: true });
      const back = await run(kalyanchik);
      assert.deepEqual(summary(back), [["Aroma both", "price", 2100, 2000, "price-changed", ["Kalyanchik"], "applied"]], "the main supplier sets the price again");

      site.product("k1", { inStock: false });
      site.product("s1", { inStock: false });
      const stillStorm = await run(kalyanchik);
      assert.deepEqual(
        summary(stillStorm),
        [["Aroma both", "price", 2000, 2100, "price-changed", ["Storm Hookah"], "applied"]],
        "Storm's latest full run still had it in stock, so the stock stays"
      );
      const out = await run(storm);
      assert.deepEqual(summary(out), [
        ["Aroma both", "price", 2100, 2000, "price-changed", ["Kalyanchik"], "applied"],
        ["Aroma both", "numberOf", 10, 0, "all-suppliers-out", ["Kalyanchik", "Storm Hookah"], "applied"],
      ]);
      assert.match(formatMcpRunReport(out).join("\n"), /• Aroma both: 10 → 0 шт\., немає в жодного прив'язаного постачальника \(Kalyanchik: немає; Storm Hookah: немає\)/);
      assert.deepEqual(await stocks(both), [0, 0, 0, 0]);
      assert.deepEqual(await prices(both), [2000, 2000, 2000, 2000], "nobody has it: the main supplier's price");
      assert.deepEqual(await stocks(kalOnly), [2, 2, 2, 2]);
      assert.deepEqual(await stocks(stormOnly), [2, 2, 2, 2]);
    });

    test("a failed run of the other supplier keeps the stock and the report says why", async () => {
      const product = await fixtures.createProduct({ name: "Stale storm", ruName: "Шторм", stock: 5, price: 2000 });
      await linkTo(product, kalyanchik, "k3");
      await linkTo(product, storm, "s3");
      site.product("k3", { inStock: false });
      site.fail(site.pageUrl("storm/"));
      assert.equal((await run(storm)).status, "failed");

      const result = await run(kalyanchik);

      assert.deepEqual(result.apply.changes.filter((change) => change.productDocumentId === product.documentId), []);
      const warning = result.apply.warnings.find((entry) => entry.productDocumentId === product.documentId);
      assert.equal(warning.code, "other-supplier-stale");
      assert.deepEqual(warning.staleSources.map((source) => [source.supplierName, source.reason]), [["Storm Hookah", "no-successful-full-run"]]);
      assert.match(formatMcpRunReport(result).join("\n"), /• Stale storm: немає свіжих даних іншого прив'язаного постачальника \(Storm Hookah — останній повний обхід не вдався\), тож наявність не змінено/);
      assert.equal((await strapi.db.query(SUPPLIER_UID).findOne({ where: { documentId: kalyanchik.documentId } })).lastRunSummary.otherSupplierStale, 1);
      assert.deepEqual(await stocks(product), [5, 5, 5, 5]);

      site.heal(site.pageUrl("storm/"));
      site.product("s3", { inStock: false });
      await run(storm);
      assert.deepEqual(await stocks(product), [0, 0, 0, 0], "once both are fresh and out, the stock goes to 0");

      await strapi.documents(SUPPLIER_UID).update({ documentId: storm.documentId, data: { enabled: false } });
      site.product("s3", { inStock: true });
      await setStock(product, 3);
      const disabled = await run(kalyanchik);
      assert.deepEqual(
        disabled.apply.changes.filter((change) => change.productDocumentId === product.documentId).map((change) => [change.field, change.to, change.reason]),
        [["numberOf", 0, "supplier-out-of-stock"]],
        "a disabled Storm is left out, so Kalyanchik decides alone"
      );
      assert.equal(disabled.apply.warnings.filter((entry) => entry.productDocumentId === product.documentId).length, 0);
      assert.deepEqual(await stocks(product), [0, 0, 0, 0]);
      await strapi.documents(SUPPLIER_UID).update({ documentId: storm.documentId, data: { enabled: true } });
      await run(storm);
    });

    test("a supplier in report mode does not decide for an apply supplier and only reports", async () => {
      const product = await fixtures.createProduct({ name: "Report storm", ruName: "Отчет", stock: 4, price: 2000 });
      site.product("k4", { price: 2000, inStock: false });
      site.product("s4", { price: 2100, inStock: true });
      site.listing("kal/", ["k1", "k2", "k3", "k4"]);
      site.listing("storm/", ["s1", "s2", "s3", "s4"]);
      await run(kalyanchik);
      await run(storm);
      await linkTo(product, kalyanchik, "k4");
      await linkTo(product, storm, "s4");
      await strapi.documents(SUPPLIER_UID).update({ documentId: storm.documentId, data: { mode: "report" } });
      try {
        const kalRun = await run(kalyanchik);
        const mine = kalRun.apply.changes.filter((change) => change.productDocumentId === product.documentId);
        assert.deepEqual(mine.map((change) => [change.field, change.to, change.reason, change.status]), [["numberOf", 0, "supplier-out-of-stock", "applied"]]);
        assert.deepEqual(kalRun.apply.warnings.filter((entry) => entry.productDocumentId === product.documentId), []);
        const unused = kalRun.apply.unusedSuppliers.find((entry) => entry.supplierDocumentId === storm.documentId);
        assert.deepEqual([unused.reason, unused.products], ["supplier-report-mode", kalRun.apply.multiSupplierProducts]);
        assert.match(formatMcpRunReport(kalRun).join("\n"), /Не враховано \(1\):\n• Storm Hookah: постачальник у режимі звіту, його дані не враховано для \d+ прив'язаних товарів/);
        assert.deepEqual(await stocks(product), [0, 0, 0, 0]);

        const stormRun = await run(storm);
        assert.equal(stormRun.mode, "report");
        const would = stormRun.apply.changes.filter((change) => change.productDocumentId === product.documentId);
        assert.deepEqual(
          would.map((change) => [change.field, change.to, change.status]),
          [
            ["price", 2100, "planned"],
            ["numberOf", 10, "planned"],
          ],
          "its own run reports what it would do with both suppliers' data"
        );
        assert.deepEqual(await stocks(product), [0, 0, 0, 0]);
      } finally {
        await strapi.documents(SUPPLIER_UID).update({ documentId: storm.documentId, data: { mode: "apply" } });
      }
    });

    test("a supplier whose items are whole models takes no colour and its links decide as the model", async () => {
      const product = await fixtures.createProduct({ name: "Storm red", ruName: "Шторм красный", stock: 0, price: 2100 });
      site.product("s5", { price: 2100, inStock: true });
      site.listing("storm/", ["s1", "s2", "s3", "s4", "s5"]);
      await run(storm);
      const item = await itemOf(storm, "s5");
      kalyanchikAdapter.hasOptions = false;
      try {
        await assert.rejects(
          linkProductToSupplierItem(strapi, { product: product.documentId, supplierItem: item.documentId, supplierOption: "Red" }),
          /lists every colour as a separate item, so its links take no supplierOption/
        );
        await assert.rejects(
          strapi.documents(SUPPLIER_LINK_UID).create({ data: { product: product.documentId, supplierItem: item.documentId, supplierOption: "Red" } }),
          /lists every colour as a separate item/
        );
        await linkProductToSupplierItem(strapi, { product: product.documentId, supplierItem: item.documentId });
        await strapi.db.query(SUPPLIER_LINK_UID).updateMany({ where: { product: product.documentId }, data: { supplierOption: "Red" } });
        const result = await run(storm);
        const mine = result.apply.changes.filter((change) => change.productDocumentId === product.documentId);
        assert.deepEqual(mine.map((change) => [change.field, change.to, change.reason, change.option]), [["numberOf", 10, "supplier-in-stock", null]], "the stored colour is ignored");
        assert.deepEqual(result.apply.warnings.filter((entry) => entry.productDocumentId === product.documentId), []);
      } finally {
        kalyanchikAdapter.hasOptions = true;
      }
    });
  });
});
