import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";

import { CONFIRMED, createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";
import { takeOver } from "./support/supplier-runs.mjs";

const require = createRequire(import.meta.url);
const { loadOrders } = require("../src/supplier-procurement/orders.js");
const { readSnapshot } = require("../src/supplier-procurement/snapshot.js");
const { READ_FIELDS, loadCatalog } = require("../src/supplier-procurement/catalog.js");
const stormAdapter = require("../src/supplier-watch/adapters/stormhookah.js");
const { HttpError } = require("../src/supplier-watch/http.js");
const { resolveOffers, sourceDemand } = require("../src/supplier-procurement/offers.js");
const { packingFees } = require("../src/supplier-procurement/money.js");
const { allocate } = require("../src/supplier-procurement/allocate.js");
const { crawlSupplier, resetInterruptedRuns, withSupplierLock } = require("../src/supplier-watch/crawl.js");
const { runSupplier } = require("../src/supplier-watch/run.js");
const { prepareSupplierOrder } = require("../src/supplier-procurement/prepare.js");
const { setOwnStock } = require("../src/supplier-watch/own-stock.js");
const {
  SUPPLIER_ITEM_UID,
  SUPPLIER_LINK_UID,
  SUPPLIER_UID,
  SUPPLIER_WATCH_SETTINGS_UID,
  SUPPLIER_WATCH_UID,
} = require("../src/supplier-watch/content-types.js");

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-12-28T10:00:00.000Z");
const FULL = new Date("2026-12-27T03:00:00.000Z");
const SEEN = new Date("2026-12-27T03:00:01.000Z");
const READ = "2026-12-27T03:00:02.000Z";
const TARGETED = new Date("2026-12-27T12:00:00.000Z");
const TARGETED_SEEN = new Date("2026-12-27T12:00:01.000Z");
const TARGETED_READ = "2026-12-27T12:00:02.000Z";
const LATER = new Date("2026-12-27T18:00:00.000Z");
const HOSTS = {
  "kalyanchik-opt": "https://opt.kalyanchik.ua/",
  stormhookah: "https://www.stormhookah.com.ua/",
  "kalyanchik-retail": "https://kalyanchik.ua/uk/",
};
const OFFER_KEYS = [
  "checkedAt",
  "colorSku",
  "currentCostKop",
  "itemId",
  "keepCost",
  "model",
  "option",
  "previousCostKop",
  "priceCheckedAt",
  "priceScope",
  "priority",
  "purchasePriceKop",
  "skuStatus",
  "source",
  "supplierId",
  "tableCheckedAt",
  "url",
];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CUSTOMER_COLUMNS = /phone_number|last_name|address|department|street|promocode|ttn/i;
const fixture = (name) => readFileSync(new URL(`./fixtures/supplier-watch/${name}`, import.meta.url), "utf8");

let app;
let strapi;
let f;
let sequence = 0;

before(async () => {
  if (SKIP_REASON) return;
  app = await startStrapi({ name: "supplier_procurement_offers" });
  strapi = app.strapi;
  f = createOrderFixtures(strapi);
  await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).create({ data: { keepCostBrands: ["Swipe"] } });
});
after(() => app?.stop());

const createSupplier = (adapter, fields = {}) => {
  sequence += 1;
  return strapi.documents(SUPPLIER_UID).create({
    data: {
      name: `${adapter} ${sequence}`,
      baseUrl: HOSTS[adapter],
      adapter,
      enabled: true,
      mode: "apply",
      priority: 100,
      intervalDays: 7,
      lastFullRunAt: FULL,
      lastFullRunStatus: "ok",
      lastRunAt: FULL,
      lastRunStatus: "ok",
      ...fields,
    },
  });
};

// A dealer supplier whose latest usable full run stored this ID; the documents API takes no such field.
const identified = async (fullRunId, fields = {}) => {
  const supplier = await createSupplier("kalyanchik-opt", fields);
  await strapi.db.query(SUPPLIER_UID).update({ where: { id: supplier.id }, data: { dealerFullRunId: fullRunId } });
  return supplier;
};

const createCard = (supplier, { evidence = {}, ...fields } = {}) => {
  sequence += 1;
  const externalId = String(20000 + sequence);
  const stored = {
    externalId,
    url: `${HOSTS[supplier.adapter]}${externalId}_card/`,
    name: `Картка ${externalId}`,
    brand: "Hornet",
    model: `M-${externalId}`,
    price: 1990,
    costPrice: 130,
    inStock: true,
    options: [],
    state: "linked",
    lastSeenAt: SEEN,
    lastPageAt: SEEN,
    ...fields,
  };
  const dealerEvidence = evidence && {
    supplierDocumentId: supplier.documentId,
    adapter: supplier.adapter,
    externalId: stored.externalId,
    runAt: FULL.toISOString(),
    priceCheckedAt: READ,
    checkedCostKop: Math.round(stored.costPrice * 100),
    priceScope: "variant",
    tableCheckedAt: null,
    colors: [],
    stormSku: null,
    choice: supplier.adapter === "kalyanchik-opt" ? false : null,
    runStatus: "ok",
    ...evidence,
  };
  return strapi.documents(SUPPLIER_ITEM_UID).create({ data: { ...stored, supplier: supplier.documentId, dealerEvidence } });
};

const link = (product, card, supplierOption = null) =>
  strapi.documents(SUPPLIER_LINK_UID).create({
    data: { product: product.documentId, supplierItem: card.documentId, supplierOption },
  });

const createProduct = (fields = {}) => {
  sequence += 1;
  return f.createProduct({ name: `Товар ${sequence}`, ...fields });
};

const linked = async (supplier, cardFields = {}, option = null, productFields = {}) => {
  const product = await createProduct(productFields);
  const card = await createCard(supplier, cardFields);
  await link(product, card, option);
  return { product, card };
};

const lineOf = (product, quantity = 1, extra = {}) => ({
  compositeId: product.compositeId,
  odId: product.odId,
  name: product.name,
  price: 100,
  discount: 0,
  quantity,
  ...extra,
});

const insertOrder = (items, row = {}) =>
  f.insertOrder({ status: CONFIRMED, status_changed_at: NOW, order: items, ...row });

const resolve = (order, now = NOW) =>
  readSnapshot(strapi, async (trx) => {
    const { orders } = await loadOrders(strapi, trx, { orderId: order.id }, now);
    const catalog = await loadCatalog(strapi, trx, orders[0].lines);
    return { order: orders[0], catalog, ...resolveOffers(orders[0], catalog, now) };
  });

const resolveProducts = async (products, now = NOW) => resolve(await insertOrder(products.map((product) => lineOf(product))), now);

const groupOf = (result, product) => result.groups.find((group) => group.key === product.documentId) ?? null;
const manualOf = (result, product) => result.manual.find((entry) => entry.key === product.documentId) ?? null;
const offerOf = (result, product) => {
  const group = groupOf(result, product);
  assert.ok(group, `product ${product.name} has a group: ${JSON.stringify(manualOf(result, product))}`);
  assert.equal(group.offers.length, 1);
  return group.offers[0];
};
const candidateOf = (result, product) => {
  const entry = manualOf(result, product);
  assert.ok(entry, `product ${product.name} needs a manual check: ${JSON.stringify(groupOf(result, product))}`);
  assert.equal(entry.candidates.length, 1);
  return entry.candidates[0];
};
const sources = (offers) => offers.map((offer) => offer.source);
const productRows = (product) => f.products().where("document_id", product.documentId);

const catalogQueries = (order) =>
  readSnapshot(strapi, async (trx) => {
    const { orders } = await loadOrders(strapi, trx, { orderId: order.id }, NOW);
    const queries = [];
    const listen = ({ sql }) => queries.push(sql);
    strapi.db.connection.client.on("query", listen);
    try {
      await loadCatalog(strapi, trx, orders[0].lines);
    } finally {
      strapi.db.connection.client.removeListener("query", listen);
    }
    return queries;
  });

const hoseColors = [
  { optionId: "7", name: "Синій", colorSku: "00817-B", skuStatus: "verified" },
  { optionId: "8", name: "Червоний", colorSku: "817", skuStatus: "verified" },
];
const hoseOptions = [
  { name: "Синій", id: "7" },
  { name: "Червоний", id: "8" },
];

test("procurement offers keep identity and stock separate", { skip: SKIP_REASON }, async (t) => {
  const kalyanchik = await createSupplier("kalyanchik-opt", { priority: 10 });
  const storm = await createSupplier("stormhookah", { priority: 20 });
  const retail = await createSupplier("kalyanchik-retail", { priority: 30 });
  const hose = await createCard(kalyanchik, {
    model: "H-20",
    costPrice: 900,
    options: hoseOptions,
    evidence: { priceScope: "card", tableCheckedAt: READ, colors: hoseColors },
  });
  const blue = await f.createProduct({ name: "Шланг синій", ruName: "Шланг синий" });
  const red = await f.createProduct({ name: "Шланг червоний", ruName: "Шланг красный" });
  await link(blue, hose, " синій ");
  await link(red, hose, "ЧЕРВОНИЙ");
  await productRows(blue).where("locale", "uk").whereNull("published_at").update({ name: "Чернетка назви" });

  await t.test("two colours of one model stay two variants and equal lines add up", async () => {
    const order = await insertOrder([lineOf(blue), lineOf(red), lineOf(blue)]);
    const { groups, manual, catalog } = await resolve(order);

    assert.deepEqual(manual, []);
    assert.deepEqual(groups.map((g) => g.quantity), [2, 1]);
    assert.ok(groups[0].warnings.includes("check-quantity"));
    assert.deepEqual(groups[1].warnings, []);
    assert.deepEqual(groups.map((g) => g.offers[0].colorSku), ["00817-B", "817"]);
    assert.deepEqual(groups.map((g) => [g.key, g.name]), [
      [blue.documentId, "Шланг синій"],
      [red.documentId, "Шланг червоний"],
    ]);
    assert.deepEqual(groups[0].lines.map((l) => [l.position, l.quantity, l.revenueKop]), [
      [1, 1, 10000],
      [3, 1, 10000],
    ]);
    assert.equal(catalog.rows.get(blue.documentId).length, 4, "both locales, draft and published");
    assert.deepEqual(
      [catalog.byOdId.get(blue.odId), catalog.byCompositeId.get(red.compositeId)],
      [[blue.documentId], [red.documentId]],
      "locales and drafts of one product are one match"
    );
    assert.deepEqual([...catalog.rows.keys()], [blue.documentId, red.documentId]);
    assert.deepEqual(Object.keys(groups[0].offers[0]).sort(), OFFER_KEYS);
    assert.deepEqual(groups[0].offers, [
      {
        source: "kalyanchik",
        supplierId: kalyanchik.documentId,
        priority: 10,
        itemId: hose.documentId,
        model: "H-20",
        option: "синій",
        colorSku: "00817-B",
        skuStatus: "verified",
        url: hose.url,
        checkedAt: SEEN.toISOString(),
        priceCheckedAt: READ,
        tableCheckedAt: READ,
        priceScope: "card",
        currentCostKop: 90000,
        previousCostKop: null,
        purchasePriceKop: null,
        keepCost: false,
      },
    ]);
    assert.deepEqual([groups[0].referenceOffers, groups[0].rejected, groups[0].stock], [[], [], null]);
  });

  await t.test("a line is matched by its saved keys only", async () => {
    const unlinked = await createProduct();
    const twinA = await createProduct();
    const twinB = await createProduct();
    await productRows(twinB).update({ od_id: twinA.odId });
    const order = await insertOrder([
      lineOf(blue),
      lineOf(blue, 1, { compositeId: red.compositeId }),
      lineOf(blue, 1, { odId: " 987654 ", compositeId: red.compositeId }),
      lineOf(blue, 1, { odId: `\t${blue.odId}\n`, compositeId: red.compositeId }),
      lineOf(blue, 1, { odId: null, compositeId: null }),
      lineOf(blue, 1, { odId: "77.5" }),
      lineOf(blue, 1, { odId: undefined, compositeId: "missing-product" }),
      lineOf(unlinked),
      lineOf(twinA, 1, { compositeId: "" }),
      lineOf(red, 1, { compositeId: "" }),
      lineOf(twinB, 1, { odId: twinA.odId }),
      lineOf(twinA),
    ]);
    const result = await resolve(order);
    const hoseCandidate = {
      source: "kalyanchik",
      supplierId: kalyanchik.documentId,
      itemId: hose.documentId,
      url: hose.url,
      reason: null,
      detail: null,
      warnings: [],
    };

    assert.deepEqual(
      result.order.lines.slice(1, 6).map((l) => [l.position, l.odId, l.compositeId, l.name]),
      [
        [2, blue.odId, red.compositeId, blue.name],
        [3, 987654, red.compositeId, blue.name],
        [4, blue.odId, red.compositeId, blue.name],
        [5, null, null, blue.name],
        [6, null, null, blue.name],
      ],
      "the lines come from the order reader as they are"
    );
    assert.deepEqual(
      result.groups.map((g) => [g.key, g.quantity, g.lines.map((l) => l.position)]),
      [
        [blue.documentId, 1, [1]],
        [red.documentId, 1, [10]],
      ],
      "the healthy lines are resolved on their own"
    );
    assert.deepEqual(result.groups.map((g) => g.offers[0].colorSku), ["00817-B", "817"]);
    assert.deepEqual(
      result.manual.map((entry) => [entry.position, entry.reason, entry.key, entry.candidates.length]),
      [
        [2, "identity-conflict", null, 2],
        [3, "identity-conflict", null, 1],
        [4, "identity-conflict", null, 2],
        [5, "no-identity", null, 0],
        [6, "no-identity", null, 0],
        [7, "product-not-found", null, 0],
        [8, "no-source", unlinked.documentId, 0],
        [9, "product-ambiguous", null, 0],
        [11, "no-source", twinB.documentId, 0],
        [12, "no-source", twinA.documentId, 0],
      ],
      "a number shared by two products counts only together with the other key"
    );
    assert.deepEqual(
      result.manual[0],
      {
        position: 2,
        odId: blue.odId,
        compositeId: red.compositeId,
        name: blue.name,
        quantity: 1,
        revenueKop: 10000,
        key: null,
        reason: "identity-conflict",
        until: null,
        candidates: [
          { ...hoseCandidate, option: "синій", productKey: blue.documentId, matchedBy: ["odId"] },
          { ...hoseCandidate, option: "ЧЕРВОНИЙ", productKey: red.documentId, matchedBy: ["compositeId"] },
        ],
        referenceOffers: [],
      },
      "the cards of both named products are shown and none is chosen"
    );
    assert.deepEqual(
      result.manual[1].candidates,
      [{ ...hoseCandidate, option: "ЧЕРВОНИЙ", productKey: red.documentId, matchedBy: ["compositeId"] }],
      "an unknown number leaves the cards of the product the other key names"
    );
    assert.deepEqual(result.manual.find((entry) => entry.position === 9).candidates, []);
  });

  const ownCard = await createCard(storm, { costPrice: 400, evidence: { stormSku: "ST-OWN" } });
  const own = await f.createProduct({ name: "Власна чаша", ruName: "Своя чаша", stock: 0 });
  await link(own, ownCard);
  await setOwnStock(strapi, { product: own.documentId, ownStock: true });

  await t.test("reserved own stock is not deducted again and never replaced by a dealer", async () => {
    const reserved = await resolve(await insertOrder([lineOf(own, 2)], { stock_reserved: true }));
    const reservedOwn = reserved.groups[0];
    assert.deepEqual(reservedOwn.offers.map((o) => o.source), ["own"]);
    assert.deepEqual([reservedOwn.quantity, reservedOwn.warnings, reservedOwn.stock], [2, [], { reserved: true, available: 0 }]);
    assert.deepEqual(sources(reservedOwn.referenceOffers), ["storm"]);
    assert.deepEqual(Object.keys(reservedOwn.offers[0]).sort(), OFFER_KEYS);

    const open = await insertOrder([lineOf(own, 2)], { stock_reserved: false });
    await productRows(own).update({ number_of: 1 });
    const short = (await resolve(open)).groups[0];
    assert.deepEqual([sources(short.offers), short.warnings, short.stock], [["own"], ["check-stock"], { reserved: false, available: 1 }]);

    await productRows(own).where("locale", "ru").update({ number_of: 9 });
    const unknown = (await resolve(open)).groups[0];
    assert.deepEqual([sources(unknown.offers), unknown.warnings, unknown.stock], [["own"], ["check-stock"], { reserved: false, available: null }]);

    await productRows(own).update({ number_of: 2 });
    const enough = (await resolve(open)).groups[0];
    assert.deepEqual([sources(enough.offers), enough.warnings, enough.stock], [["own"], [], { reserved: false, available: 2 }]);
  });

  await t.test("several cards of one source and a retail card are shown, not chosen", async () => {
    const twoCards = await createProduct();
    const first = await createCard(kalyanchik);
    const second = await createCard(kalyanchik);
    await link(twoCards, first);
    await link(twoCards, second);
    const covered = await createProduct();
    await link(covered, first);
    await link(covered, second);
    const stormCard = await createCard(storm, { evidence: { stormSku: "ST-01" } });
    await link(covered, stormCard);
    const retailCard = await createCard(retail, { evidence: null });
    const retailOnly = await createProduct();
    await link(retailOnly, retailCard);
    const withRetail = await createProduct();
    await link(withRetail, retailCard);
    await link(withRetail, stormCard);

    const result = await resolveProducts([twoCards, covered, retailOnly, withRetail]);

    assert.deepEqual(result.groups.map((g) => [g.key, sources(g.offers)]), [
      [covered.documentId, ["storm"]],
      [withRetail.documentId, ["storm"]],
    ]);
    const cards = [first, second].map((card) => ({
      source: "kalyanchik",
      supplierId: kalyanchik.documentId,
      itemId: card.documentId,
      option: null,
      url: card.url,
      reason: "several-cards",
      detail: null,
      warnings: [],
    }));
    assert.deepEqual(manualOf(result, twoCards).reason, "no-eligible-source");
    assert.deepEqual(manualOf(result, twoCards).candidates, cards);
    assert.deepEqual(groupOf(result, covered).rejected, cards.map((card) => ({ positions: [2], ...card })));
    const shownRetail = {
      source: "kalyanchik-retail",
      supplierId: retail.documentId,
      itemId: retailCard.documentId,
      option: null,
      url: retailCard.url,
      reason: "retail-only",
      detail: null,
      warnings: [],
    };
    assert.deepEqual([manualOf(result, retailOnly).reason, manualOf(result, retailOnly).candidates], ["no-eligible-source", [shownRetail]]);
    assert.deepEqual(groupOf(result, withRetail).rejected, [{ positions: [4], ...shownRetail }]);
    assert.deepEqual(groupOf(result, withRetail).referenceOffers, []);
  });

  await t.test("a restock hold blocks every source until it ends", async () => {
    const until = new Date(NOW.getTime() + 60 * 60 * 1000);
    const held = await f.createProduct({ name: "Товар під забороною", ruName: "Товар под запретом" });
    const stormCard = await createCard(storm, { evidence: { stormSku: "ST-02" } });
    const optCard = await createCard(kalyanchik);
    await link(held, stormCard);
    await link(held, optCard);
    await productRows(held).where("locale", "uk").update({ restock_held_until: new Date(until.getTime() - DAY) });
    await productRows(held).where("locale", "ru").whereNull("published_at").update({ restock_held_until: until });
    const order = await insertOrder([lineOf(held)]);

    const before = await resolve(order, new Date(until.getTime() - 1));
    assert.deepEqual(before.groups, []);
    assert.equal(before.manual[0].reason, "restock-held");
    assert.equal(before.manual[0].until, until.toISOString());
    assert.deepEqual(
      before.manual[0].candidates.map((c) => [c.source, c.url, c.reason]),
      [
        ["kalyanchik", optCard.url, null],
        ["storm", stormCard.url, null],
      ],
      "even two available cards leave the line for a manual check"
    );

    for (const moment of [until, new Date(until.getTime() + 1)]) {
      const free = await resolve(order, moment);
      assert.deepEqual(free.manual, [], moment.toISOString());
      assert.deepEqual(sources(free.groups[0].offers), ["kalyanchik", "storm"], moment.toISOString());
    }
  });

  await t.test("the catalogue is read in a fixed number of selects", async () => {
    const small = await catalogQueries(await insertOrder([lineOf(blue)]));
    const large = await catalogQueries(await insertOrder([lineOf(blue), lineOf(red), lineOf(own), lineOf(blue, 1, { odId: 987654 })]));
    const empty = await catalogQueries(await insertOrder([lineOf(blue, 1, { odId: null, compositeId: null })]));

    assert.equal(small.length, 8);
    assert.equal(large.length, small.length);
    assert.deepEqual(empty, []);
    for (const sql of [...small, ...large]) {
      assert.match(sql, /^\s*select\b/i);
      assert.doesNotMatch(sql, CUSTOMER_COLUMNS);
      assert.doesNotMatch(sql, /select\s+\*|\.\*/i);
    }
    const stored = Object.entries(READ_FIELDS).flatMap(([uid, fields]) =>
      fields.map((field) => {
        const attribute = strapi.db.metadata.get(uid).attributes[field];
        return attribute.columnName ?? attribute.joinTable.name;
      })
    );
    const named = new Set(small.join(" ").match(/"[a-z_0-9]+"/g).map((name) => name.slice(1, -1)));
    for (const name of stored) assert.ok(named.has(name), `${name} is read`);
    assert.deepEqual(Object.keys(READ_FIELDS).sort(), [
      "api::product.product",
      "api::supplier-item.supplier-item",
      "api::supplier-link.supplier-link",
      "api::supplier-own-stock.supplier-own-stock",
      "api::supplier-watch-settings.supplier-watch-settings",
      "api::supplier.supplier",
    ]);
  });
});

test("procurement offers reject stale or ambiguous sources", { skip: SKIP_REASON }, async (t) => {
  const kalyanchik = await createSupplier("kalyanchik-opt", { priority: 10 });
  const storm = await createSupplier("stormhookah", { priority: 20 });

  await t.test("absent and unknown sources keep their reasons", async () => {
    const named = await identified("full-run-2");
    const cases = {
      gone: await linked(kalyanchik, { state: "gone", stateBeforeGone: "linked" }),
      stale: await linked(kalyanchik, { lastSeenAt: new Date(FULL.getTime() - DAY), lastPageAt: new Date(FULL.getTime() - DAY) }),
      soldOut: await linked(kalyanchik, { inStock: false }),
      noStockData: await linked(kalyanchik, { inStock: null }),
      pageError: await linked(kalyanchik, { lastPageError: { at: SEEN.toISOString(), status: 500 } }),
      pageNotRead: await linked(kalyanchik, { lastPageAt: new Date(FULL.getTime() - DAY) }),
      missedByFullRun: await linked(named, { evidence: { fullRunId: "full-run-1" } }),
      missedBeforeIds: await linked(named),
      missedWithoutCheck: await linked(named, { evidence: null }),
      missedUnderAnotherId: await linked(named, { evidence: { fullRunId: "full-run-1", externalId: "another" } }),
      missedThenVisited: await linked(named, {
        evidence: { fullRunId: "full-run-1", runAt: new Date(SEEN.getTime() + 1000).toISOString(), runStatus: null },
      }),
      goneAndMissed: await linked(named, { state: "gone", stateBeforeGone: "linked", evidence: { fullRunId: "full-run-1" } }),
      goneWithoutCheck: await linked(named, { state: "gone", stateBeforeGone: "linked", evidence: null }),
      ignored: await linked(kalyanchik, { state: "ignored", ignoredBy: "person" }),
      unlistedColour: await linked(kalyanchik, { options: hoseOptions }, "Зелений"),
      colourNotLinked: await linked(kalyanchik, { options: hoseOptions }),
      choiceWithoutOptions: await linked(kalyanchik, { evidence: { priceScope: "card" } }),
      choiceUnpriced: await linked(kalyanchik, { evidence: { choice: true, priceCheckedAt: null, checkedCostKop: null, priceScope: "unknown" } }),
      choiceEdited: await linked(kalyanchik, { costPrice: 120, evidence: { choice: true, priceScope: "card" } }),
      choiceInOlderCheck: await linked(kalyanchik, { evidence: { choice: true, runAt: new Date(FULL.getTime() - DAY).toISOString() } }),
      tableColoursOnly: await linked(kalyanchik, { evidence: { tableCheckedAt: READ, colors: hoseColors } }),
      twinColours: await linked(kalyanchik, { options: [...hoseOptions, { name: " синій", id: "9" }] }, "Синій"),
      optionsMissing: await linked(kalyanchik, {}, "Синій"),
      tooOld: await linked(await createSupplier("kalyanchik-opt", { lastFullRunAt: new Date(NOW.getTime() - 16 * DAY), lastRunAt: new Date(NOW.getTime() - 16 * DAY) })),
      failedFull: await linked(await createSupplier("kalyanchik-opt", { lastFullRunStatus: "failed", lastRunStatus: "failed" })),
      blockedFull: await linked(await createSupplier("kalyanchik-opt", { lastFullRunStatus: "blocked", lastRunStatus: "blocked" })),
      neverRun: await linked(await createSupplier("kalyanchik-opt", { lastFullRunAt: null, lastFullRunStatus: null, lastRunAt: null, lastRunStatus: null })),
      disabled: await linked(await createSupplier("kalyanchik-opt", { enabled: false })),
    };
    const result = await resolveProducts(Object.values(cases).map((entry) => entry.product));
    const seen = Object.fromEntries(
      Object.entries(cases).map(([name, { product }]) => {
        const candidate = candidateOf(result, product);
        return [name, [manualOf(result, product).reason, candidate.reason, candidate.detail]];
      })
    );
    const gone = candidateOf(result, cases.gone.product);
    const stale = candidateOf(result, cases.stale.product);

    assert.deepEqual(result.groups, []);
    assert.deepEqual([gone.reason, stale.reason], ["out", "unknown"]);
    assert.deepEqual(seen, {
      gone: ["no-eligible-source", "out", "supplier-gone"],
      stale: ["no-eligible-source", "unknown", "not-seen-this-run"],
      soldOut: ["no-eligible-source", "out", "supplier-out-of-stock"],
      noStockData: ["no-eligible-source", "unknown", "stock-unknown"],
      pageError: ["no-eligible-source", "unknown", "page-error"],
      pageNotRead: ["no-eligible-source", "unknown", "page-not-read-this-run"],
      missedByFullRun: ["no-eligible-source", "unknown", "not-seen-this-run"],
      missedBeforeIds: ["no-eligible-source", "unknown", "not-seen-this-run"],
      missedWithoutCheck: ["no-eligible-source", "unknown", "not-seen-this-run"],
      missedUnderAnotherId: ["no-eligible-source", "unknown", "not-seen-this-run"],
      missedThenVisited: ["no-eligible-source", "unknown", "not-seen-this-run"],
      goneAndMissed: ["no-eligible-source", "out", "supplier-gone"],
      goneWithoutCheck: ["no-eligible-source", "out", "supplier-gone"],
      ignored: ["no-eligible-source", "item-ignored", null],
      unlistedColour: ["no-eligible-source", "out", "option-not-listed"],
      colourNotLinked: ["no-eligible-source", "variant-required", null],
      choiceWithoutOptions: ["no-eligible-source", "variant-required", null],
      choiceUnpriced: ["no-eligible-source", "variant-required", null],
      choiceEdited: ["no-eligible-source", "variant-required", null],
      choiceInOlderCheck: ["no-eligible-source", "variant-required", null],
      tableColoursOnly: ["no-eligible-source", "variant-required", null],
      twinColours: ["no-eligible-source", "variant-ambiguous", null],
      optionsMissing: ["no-eligible-source", "unknown", "options-missing"],
      tooOld: ["no-eligible-source", "unknown", "full-run-too-old"],
      failedFull: ["no-eligible-source", "unknown", "no-successful-full-run"],
      blockedFull: ["no-eligible-source", "unknown", "no-successful-full-run"],
      neverRun: ["no-eligible-source", "unknown", "no-successful-full-run"],
      disabled: ["no-eligible-source", "supplier-disabled", null],
    });
    assert.equal(gone.url, cases.gone.card.url);
    assert.deepEqual(manualOf(result, cases.gone.product).referenceOffers, []);
  });

  await t.test("a usable source replaces a rejected one and the rejection stays visible", async () => {
    const { product, card: goneCard } = await linked(kalyanchik, { state: "gone", stateBeforeGone: "linked" });
    const stormCard = await createCard(storm, { costPrice: 800, evidence: { stormSku: "ST-10" } });
    await link(product, stormCard);
    const result = await resolveProducts([product]);
    const group = groupOf(result, product);

    assert.deepEqual(result.manual, []);
    assert.deepEqual(group.offers.map((o) => [o.source, o.model, o.option, o.colorSku, o.skuStatus, o.currentCostKop, o.priceScope]), [
      ["storm", "ST-10", null, null, null, 80000, "variant"],
    ]);
    assert.deepEqual(group.rejected, [
      {
        positions: [1],
        source: "kalyanchik",
        supplierId: kalyanchik.documentId,
        itemId: goneCard.documentId,
        option: null,
        url: goneCard.url,
        reason: "out",
        detail: "supplier-gone",
        warnings: [],
      },
    ]);
  });

  await t.test("dealer prices count only from a finished check of that card and field", async () => {
    const partial = await createSupplier("kalyanchik-opt", { lastFullRunStatus: "partial", lastRunStatus: "partial" });
    const partialLater = await createSupplier("kalyanchik-opt", { lastRunAt: TARGETED, lastRunStatus: "partial" });
    const targeted = { lastRunAt: TARGETED, lastRunStatus: "ok" };
    const touched = { lastSeenAt: TARGETED_SEEN, lastPageAt: TARGETED_SEEN };
    const targetedEvidence = { runAt: TARGETED.toISOString(), priceCheckedAt: TARGETED_READ };
    const unconfirmed = { ...targetedEvidence, runStatus: null };
    const unpriced = { priceCheckedAt: null, checkedCostKop: null, priceScope: "unknown" };
    const colourTable = { priceScope: "card", tableCheckedAt: TARGETED_READ, colors: hoseColors };
    const seenPlain = { noChoiceBefore: true };
    const sections = await createSupplier("kalyanchik-opt", { lastRunAt: LATER, lastRunStatus: "ok" });
    const running = await createSupplier("kalyanchik-opt", { lastRunAt: TARGETED, lastRunStatus: "running" });
    const failed = await createSupplier("kalyanchik-opt", { lastRunAt: TARGETED, lastRunStatus: "failed" });
    const blocked = await createSupplier("kalyanchik-opt", { lastRunAt: TARGETED, lastRunStatus: "blocked" });
    const other = await createSupplier("kalyanchik-opt");
    const named = await identified("full-run-2", targeted);
    const ofFullRun = { fullRunId: "full-run-2" };
    const current = {
      confirmed: await linked(kalyanchik),
      ofNamedFullRun: await linked(named, { evidence: ofFullRun }),
      targetedAfterNamedFullRun: await linked(named, { ...touched, evidence: { ...targetedEvidence, ...ofFullRun } }),
      targetedCheck: await linked(await createSupplier("kalyanchik-opt", targeted), { ...touched, evidence: targetedEvidence }),
      earlierSection: await linked(sections, { ...touched, evidence: targetedEvidence }),
      laterSection: await linked(sections, {
        lastSeenAt: new Date(LATER.getTime() + 1000),
        lastPageAt: new Date(LATER.getTime() + 1000),
        evidence: { runAt: LATER.toISOString(), priceCheckedAt: new Date(LATER.getTime() + 2000).toISOString() },
      }),
      untouchedSection: await linked(sections),
      partialRead: await linked(partial, { evidence: { runStatus: "partial" } }),
      partialSection: await linked(partialLater, { ...touched, evidence: { ...targetedEvidence, runStatus: "partial" } }),
      besideRunning: await linked(running),
      besideFailed: await linked(failed),
      besideBlocked: await linked(blocked),
    };
    const historical = {
      skipped: await linked(kalyanchik, { evidence: { priceCheckedAt: null, checkedCostKop: null, priceScope: "unknown" } }),
      beforeFullRun: await linked(kalyanchik, { evidence: { runAt: new Date(FULL.getTime() - DAY).toISOString(), priceCheckedAt: new Date(FULL.getTime() - DAY + 2000).toISOString() } }),
      readBeforeRun: await linked(kalyanchik, { evidence: { priceCheckedAt: new Date(FULL.getTime() - 1).toISOString() } }),
      edited: await linked(kalyanchik, { costPrice: 120, evidence: { checkedCostKop: 13000 } }),
      noEvidence: await linked(kalyanchik, { options: hoseOptions, evidence: null }, "Синій"),
      partialUnpriced: await linked(partial, { evidence: { ...unpriced, runStatus: "partial" } }),
      afterLatestRun: await linked(kalyanchik, { evidence: { runAt: TARGETED.toISOString(), priceCheckedAt: TARGETED_READ } }),
      writtenByRunning: await linked(running, { evidence: { ...unconfirmed, ...seenPlain } }),
      writtenByFailed: await linked(failed, { evidence: { ...unconfirmed, ...seenPlain } }),
      writtenByBlocked: await linked(blocked, { evidence: { ...unconfirmed, ...seenPlain } }),
      writtenAfterNamedFullRun: await linked(named, { evidence: { ...unconfirmed, ...seenPlain, ...ofFullRun } }),
      aheadOfCard: await linked(sections, { options: hoseOptions, evidence: { ...targetedEvidence, ...colourTable } }, "Синій"),
      partialAheadOfCard: await linked(
        partialLater,
        { options: hoseOptions, evidence: { ...targetedEvidence, ...colourTable, runStatus: "partial" } },
        "Синій"
      ),
      aheadOfSighting: await linked(sections, { lastPageAt: TARGETED_SEEN, evidence: targetedEvidence }),
    };
    const unfinished = {
      running: await linked(running, { ...touched, evidence: unconfirmed }),
      failed: await linked(failed, { ...touched, evidence: unconfirmed }),
      blocked: await linked(blocked, { ...touched, evidence: unconfirmed }),
      failedBeforeLaterRun: await linked(sections, { ...touched, evidence: unconfirmed }),
      failedUnpriced: await linked(sections, { ...touched, evidence: { ...unconfirmed, ...unpriced } }),
      lostLock: await linked(await createSupplier("kalyanchik-opt", targeted), { ...touched, evidence: unconfirmed }),
      neverConfirmed: await linked(kalyanchik, { evidence: { runStatus: null } }),
      unknownOutcome: await linked(kalyanchik, { evidence: { runStatus: "blocked" } }),
      partialNotRead: await linked(partial, { lastSeenAt: new Date(FULL.getTime() - DAY), lastPageAt: new Date(FULL.getTime() - DAY) }),
      otherSupplier: await linked(kalyanchik, { evidence: { supplierDocumentId: other.documentId } }),
      otherAdapter: await linked(kalyanchik, { evidence: { adapter: "stormhookah" } }),
      otherCard: await linked(kalyanchik, { evidence: { externalId: "1" } }),
      otherCardUnconfirmed: await linked(kalyanchik, { evidence: { externalId: "1", runStatus: null } }),
      otherSupplierLaterRun: await linked(sections, { ...touched, evidence: { ...targetedEvidence, supplierDocumentId: other.documentId } }),
      undated: await linked(kalyanchik, { evidence: { runAt: null } }),
      failedAfterNamedFullRun: await linked(named, { ...touched, evidence: { ...unconfirmed, ...ofFullRun } }),
      failedOutsideNamedFullRun: await linked(named, { ...touched, evidence: { ...unconfirmed, fullRunId: "full-run-1" } }),
      writtenOutsideNamedFullRun: await linked(named, { evidence: { ...unconfirmed, fullRunId: "full-run-1" } }),
      writtenWithoutFullRun: await linked(named, { evidence: unconfirmed }),
      otherCardOfNamedFullRun: await linked(named, { evidence: { ...ofFullRun, externalId: "1" } }),
    };
    const unseen = {
      noEvidence: await linked(kalyanchik, { evidence: null }),
      writtenByRunning: await linked(running, { evidence: unconfirmed }),
      writtenByFailed: await linked(failed, { evidence: unconfirmed }),
      writtenByBlocked: await linked(blocked, { evidence: unconfirmed }),
      writtenAfterNamedFullRun: await linked(named, { evidence: { ...unconfirmed, ...ofFullRun } }),
    };
    const all = [...Object.values(current), ...Object.values(historical), ...Object.values(unfinished), ...Object.values(unseen)];
    const result = await resolveProducts(all.map((entry) => entry.product));
    const prices = (cases) =>
      Object.fromEntries(
        Object.entries(cases).map(([name, { product }]) => {
          const offer = offerOf(result, product);
          return [name, [offer.currentCostKop, offer.previousCostKop, offer.priceCheckedAt, offer.priceScope]];
        })
      );
    const unsupported = offerOf(result, historical.skipped.product);

    assert.equal(unsupported.currentCostKop, null);
    assert.deepEqual(prices(current), {
      confirmed: [13000, null, READ, "variant"],
      targetedCheck: [13000, null, TARGETED_READ, "variant"],
      earlierSection: [13000, null, TARGETED_READ, "variant"],
      laterSection: [13000, null, new Date(LATER.getTime() + 2000).toISOString(), "variant"],
      untouchedSection: [13000, null, READ, "variant"],
      partialRead: [13000, null, READ, "variant"],
      partialSection: [13000, null, TARGETED_READ, "variant"],
      besideRunning: [13000, null, READ, "variant"],
      besideFailed: [13000, null, READ, "variant"],
      besideBlocked: [13000, null, READ, "variant"],
      ofNamedFullRun: [13000, null, READ, "variant"],
      targetedAfterNamedFullRun: [13000, null, TARGETED_READ, "variant"],
    });
    assert.deepEqual(prices(historical), {
      skipped: [null, 13000, null, "unknown"],
      beforeFullRun: [null, 13000, null, "unknown"],
      readBeforeRun: [null, 13000, null, "unknown"],
      edited: [null, 12000, null, "unknown"],
      noEvidence: [null, 13000, null, "unknown"],
      partialUnpriced: [null, 13000, null, "unknown"],
      afterLatestRun: [null, 13000, null, "unknown"],
      writtenByRunning: [null, 13000, null, "unknown"],
      writtenByFailed: [null, 13000, null, "unknown"],
      writtenByBlocked: [null, 13000, null, "unknown"],
      writtenAfterNamedFullRun: [null, 13000, null, "unknown"],
      aheadOfCard: [null, 13000, null, "unknown"],
      partialAheadOfCard: [null, 13000, null, "unknown"],
      aheadOfSighting: [null, 13000, null, "unknown"],
    });
    assert.deepEqual(
      ["aheadOfCard", "partialAheadOfCard"].map((name) => {
        const offer = offerOf(result, historical[name].product);
        return [offer.option, offer.colorSku, offer.skuStatus, offer.tableCheckedAt];
      }),
      [
        ["Синій", null, "review", null],
        ["Синій", null, "review", null],
      ],
      "a check dated after the card was last seen proves neither its price nor its colour"
    );
    assert.deepEqual(
      Object.fromEntries(
        Object.entries(unfinished).map(([name, { product }]) => [name, [candidateOf(result, product).reason, candidateOf(result, product).detail]])
      ),
      {
        running: ["unknown", "run-unfinished"],
        failed: ["unknown", "run-failed"],
        blocked: ["unknown", "run-failed"],
        failedBeforeLaterRun: ["unknown", "run-failed"],
        failedUnpriced: ["unknown", "run-failed"],
        lostLock: ["unknown", "run-failed"],
        neverConfirmed: ["unknown", "run-failed"],
        unknownOutcome: ["unknown", "run-failed"],
        partialNotRead: ["unknown", "not-seen-this-run"],
        otherSupplier: ["unknown", "identity-unconfirmed"],
        otherAdapter: ["unknown", "identity-unconfirmed"],
        otherCard: ["unknown", "identity-unconfirmed"],
        otherCardUnconfirmed: ["unknown", "identity-unconfirmed"],
        otherSupplierLaterRun: ["unknown", "identity-unconfirmed"],
        undated: ["unknown", "identity-unconfirmed"],
        failedAfterNamedFullRun: ["unknown", "run-failed"],
        failedOutsideNamedFullRun: ["unknown", "run-failed"],
        writtenOutsideNamedFullRun: ["unknown", "not-seen-this-run"],
        writtenWithoutFullRun: ["unknown", "not-seen-this-run"],
        otherCardOfNamedFullRun: ["unknown", "identity-unconfirmed"],
      }
    );
    assert.deepEqual(
      Object.fromEntries(
        Object.entries(unseen).map(([name, { product }]) => [name, [candidateOf(result, product).reason, candidateOf(result, product).detail]])
      ),
      {
        noEvidence: ["dealer-card-unchecked", null],
        writtenByRunning: ["dealer-card-unchecked", null],
        writtenByFailed: ["dealer-card-unchecked", null],
        writtenByBlocked: ["dealer-card-unchecked", null],
        writtenAfterNamedFullRun: ["dealer-card-unchecked", null],
      },
      "without a confirmed dealer read of the card neither no check nor an unconfirmed one says it has no colour choice"
    );
  });

  await t.test("the stamp of the very visit ties a check to its card where the crawl started before the run by the clock", async () => {
    const BEFORE = new Date(TARGETED.getTime() - 1);
    const EARLIER = new Date(TARGETED.getTime() - 2);
    const stamped = { lastSeenAt: BEFORE, lastPageAt: BEFORE };
    const check = { runAt: TARGETED.toISOString(), priceCheckedAt: TARGETED_READ, visitAt: BEFORE.toISOString() };
    const unconfirmed = { ...check, runStatus: null, noChoiceBefore: true };
    const supplierOf = (adapter, lastRunStatus) => createSupplier(adapter, { lastRunAt: TARGETED, lastRunStatus });
    const [dealer, failed, running] = [await supplierOf("kalyanchik-opt", "ok"), await supplierOf("kalyanchik-opt", "failed"), await supplierOf("kalyanchik-opt", "running")];
    const codes = await supplierOf("stormhookah", "ok");
    const current = {
      stamped: await linked(dealer, { ...stamped, evidence: check }),
      stampedColour: await linked(
        dealer,
        { ...stamped, options: hoseOptions, evidence: { ...check, choice: true, priceScope: "card", tableCheckedAt: TARGETED_READ, colors: hoseColors } },
        "Синій"
      ),
      stampedCode: await linked(codes, { ...stamped, evidence: { ...check, stormSku: "ST-09" } }),
      pageOfAnotherVisit: await linked(codes, { ...stamped, lastPageAt: SEEN, evidence: { ...check, stormSku: "ST-09" } }),
      readBeforeRun: await linked(dealer, { ...stamped, evidence: { ...check, priceCheckedAt: BEFORE.toISOString() } }),
    };
    const historical = {
      stampOfAnotherVisit: await linked(dealer, { lastSeenAt: EARLIER, lastPageAt: EARLIER, evidence: check }),
      noMark: await linked(dealer, { ...stamped, evidence: { ...check, visitAt: undefined } }),
      markNotADate: await linked(dealer, { ...stamped, evidence: { ...check, visitAt: "before the run" } }),
      markNotAText: await linked(dealer, { ...stamped, evidence: { ...check, visitAt: BEFORE.getTime() } }),
      readBeforeVisit: await linked(dealer, { ...stamped, evidence: { ...check, priceCheckedAt: EARLIER.toISOString() } }),
      readBeforeRunOfAnotherVisit: await linked(dealer, { lastSeenAt: TARGETED, lastPageAt: TARGETED, evidence: { ...check, priceCheckedAt: BEFORE.toISOString() } }),
      writtenByFailed: await linked(failed, { lastSeenAt: EARLIER, lastPageAt: EARLIER, evidence: unconfirmed }),
      writtenByRunning: await linked(running, { evidence: unconfirmed }),
    };
    const unfinished = {
      failed: await linked(failed, { ...stamped, evidence: unconfirmed }),
      running: await linked(running, { ...stamped, evidence: unconfirmed }),
      failedPageOnly: await linked(failed, { lastPageAt: BEFORE, evidence: unconfirmed }),
      failedSightingOnly: await linked(failed, { lastSeenAt: BEFORE, evidence: unconfirmed }),
    };
    const all = [...Object.values(current), ...Object.values(historical), ...Object.values(unfinished)];
    const result = await resolveProducts(all.map((entry) => entry.product));
    const offers = (cases) =>
      Object.fromEntries(
        Object.entries(cases).map(([name, { product }]) => {
          const offer = offerOf(result, product);
          return [name, [offer.currentCostKop, offer.previousCostKop, offer.priceCheckedAt, offer.priceScope, offer.colorSku, offer.tableCheckedAt, offer.model]];
        })
      );
    const modelOf = (name) => current[name].card.model;
    const unknown = (name) => [null, 13000, null, "unknown", null, null, historical[name].card.model];

    assert.deepEqual(offers(current), {
      stamped: [13000, null, TARGETED_READ, "variant", null, null, modelOf("stamped")],
      stampedColour: [13000, null, TARGETED_READ, "card", "00817-B", TARGETED_READ, modelOf("stampedColour")],
      stampedCode: [13000, null, TARGETED_READ, "variant", null, null, "ST-09"],
      pageOfAnotherVisit: [13000, null, TARGETED_READ, "variant", null, null, null],
      readBeforeRun: [13000, null, BEFORE.toISOString(), "variant", null, null, modelOf("readBeforeRun")],
    });
    assert.deepEqual(offers(historical), Object.fromEntries(Object.keys(historical).map((name) => [name, unknown(name)])));
    assert.deepEqual(
      Object.fromEntries(
        Object.entries(unfinished).map(([name, { product }]) => [name, [candidateOf(result, product).reason, candidateOf(result, product).detail]])
      ),
      {
        failed: ["unknown", "run-failed"],
        running: ["unknown", "run-unfinished"],
        failedPageOnly: ["unknown", "run-failed"],
        failedSightingOnly: ["unknown", "run-failed"],
      }
    );
    assert.doesNotMatch(JSON.stringify([result.groups, result.manual]), /visitAt/, "the stamp of a visit is in no result");
  });

  await t.test("only a confirmed check of the current full run whose visit left the latest stamp outlasts a run that starts no later", async () => {
    const VISIT = TARGETED_SEEN;
    const AFTER_VISIT = new Date(VISIT.getTime() + 1);
    const stamped = { lastSeenAt: VISIT, lastPageAt: VISIT };
    const check = { runAt: TARGETED.toISOString(), priceCheckedAt: TARGETED_READ, visitAt: VISIT.toISOString(), fullRunId: "full-run-7" };
    const latest = (shift, lastRunStatus) => ({ lastRunAt: new Date(TARGETED.getTime() + shift), lastRunStatus });
    const earlierFailed = await identified("full-run-7", latest(-1, "failed"));
    const earlierOk = await identified("full-run-7", latest(-1, "ok"));
    const current = {
      besideEarlierFailed: await linked(earlierFailed, { ...stamped, evidence: check }),
      besideEarlierOk: await linked(earlierOk, { ...stamped, evidence: check }),
      besideRunning: await linked(await identified("full-run-7", latest(0, "running")), { ...stamped, evidence: check }),
      besideLaterBlocked: await linked(await identified("full-run-7", latest(1, "blocked")), { ...stamped, evidence: check }),
      pageOfEarlierVisit: await linked(earlierFailed, { ...stamped, lastPageAt: SEEN, evidence: check }),
    };
    const historical = {
      withoutFullRun: await linked(await createSupplier("kalyanchik-opt", latest(-1, "ok")), { ...stamped, evidence: { ...check, fullRunId: undefined } }),
      noMark: await linked(earlierOk, { ...stamped, evidence: { ...check, visitAt: undefined } }),
      seenAfterVisit: await linked(earlierOk, { ...stamped, lastSeenAt: AFTER_VISIT, evidence: check }),
      pageAfterVisit: await linked(earlierOk, { ...stamped, lastPageAt: AFTER_VISIT, evidence: check }),
    };
    const refused = {
      withoutFullRun: await linked(await createSupplier("kalyanchik-opt", latest(-1, "failed")), { ...stamped, evidence: { ...check, fullRunId: undefined } }),
      ofAnotherFullRun: await linked(earlierFailed, { ...stamped, evidence: { ...check, fullRunId: "full-run-6" } }),
      noMark: await linked(earlierFailed, { ...stamped, evidence: { ...check, visitAt: undefined } }),
      markNotADate: await linked(earlierFailed, { ...stamped, evidence: { ...check, visitAt: "at the visit" } }),
      seenAfterVisit: await linked(earlierFailed, { ...stamped, lastSeenAt: AFTER_VISIT, evidence: check }),
      pageAfterVisit: await linked(earlierFailed, { ...stamped, lastPageAt: AFTER_VISIT, evidence: check }),
      unconfirmed: await linked(earlierFailed, { ...stamped, evidence: { ...check, runStatus: null } }),
      unconfirmedBesideOk: await linked(earlierOk, { ...stamped, evidence: { ...check, runStatus: null } }),
    };
    const all = [...Object.values(current), ...Object.values(historical), ...Object.values(refused)];
    const result = await resolveProducts(all.map((entry) => entry.product));
    const prices = (cases) =>
      Object.fromEntries(
        Object.entries(cases).map(([name, { product }]) => {
          const offer = offerOf(result, product);
          return [name, [offer.currentCostKop, offer.previousCostKop, offer.priceCheckedAt]];
        })
      );

    assert.deepEqual(prices(current), Object.fromEntries(Object.keys(current).map((name) => [name, [13000, null, TARGETED_READ]])));
    assert.deepEqual(prices(historical), Object.fromEntries(Object.keys(historical).map((name) => [name, [null, 13000, null]])));
    assert.deepEqual(
      Object.fromEntries(Object.entries(refused).map(([name, { product }]) => [name, candidateOf(result, product).detail])),
      {
        withoutFullRun: "run-failed",
        ofAnotherFullRun: "not-seen-this-run",
        noMark: "run-failed",
        markNotADate: "run-failed",
        seenAfterVisit: "run-failed",
        pageAfterVisit: "run-failed",
        unconfirmed: "run-failed",
        unconfirmedBesideOk: "run-failed",
      }
    );
  });

  await t.test("a read without a colour choice lifts a known choice only when its run is confirmed", async () => {
    const failed = await createSupplier("kalyanchik-opt", { lastRunAt: TARGETED, lastRunStatus: "failed" });
    const partial = await createSupplier("kalyanchik-opt", { lastFullRunStatus: "partial", lastRunStatus: "partial" });
    const lifting = { choice: false, choiceBefore: true };
    const aheadOfCard = { runAt: TARGETED.toISOString(), priceCheckedAt: TARGETED_READ };
    const held = {
      unconfirmed: await linked(failed, { evidence: { ...lifting, ...aheadOfCard, runStatus: null } }),
      unknownOutcome: await linked(failed, { evidence: { ...lifting, ...aheadOfCard, runStatus: "blocked" } }),
    };
    const lifted = {
      confirmed: await linked(kalyanchik, { evidence: lifting }),
      confirmedPartial: await linked(partial, { evidence: { ...lifting, runStatus: "partial" } }),
      seenPlainBefore: await linked(failed, { evidence: { choice: false, noChoiceBefore: true, ...aheadOfCard, runStatus: null } }),
    };
    const nothingKnown = await linked(failed, { evidence: { choice: false, ...aheadOfCard, runStatus: null } });
    const result = await resolveProducts([...Object.values(held), ...Object.values(lifted), nothingKnown].map((entry) => entry.product));

    assert.deepEqual(
      Object.values(held).map(({ product }) => [manualOf(result, product).reason, candidateOf(result, product).reason]),
      [
        ["no-eligible-source", "variant-required"],
        ["no-eligible-source", "variant-required"],
      ]
    );
    assert.deepEqual(
      Object.values(lifted).map(({ product }) => [offerOf(result, product).option, offerOf(result, product).currentCostKop]),
      [
        [null, 13000],
        [null, 13000],
        [null, null],
      ]
    );
    assert.deepEqual(
      [manualOf(result, nothingKnown.product).reason, candidateOf(result, nothingKnown.product).reason],
      ["no-eligible-source", "dealer-card-unchecked"],
      "an unconfirmed read without a choice has nothing to lift and proves nothing"
    );
  });

  await t.test("a dealer card without a linked colour is bought only after a confirmed dealer read found no choice", async () => {
    const failed = await createSupplier("kalyanchik-opt", { lastRunAt: TARGETED, lastRunStatus: "failed" });
    const partial = await createSupplier("kalyanchik-opt", { lastFullRunStatus: "partial", lastRunStatus: "partial" });
    const guestOnly = { choice: null, priceCheckedAt: null, checkedCostKop: null, priceScope: "unknown" };
    const aheadOfCard = { runAt: TARGETED.toISOString(), priceCheckedAt: TARGETED_READ };
    const unseen = {
      guestOnly: await linked(kalyanchik, { evidence: guestOnly }),
      guestOnlyPartial: await linked(partial, { evidence: { ...guestOnly, runStatus: "partial" } }),
      guestOnlyPriced: await linked(kalyanchik, { evidence: { choice: null } }),
      legacy: await linked(kalyanchik, { evidence: null }),
      unconfirmedRead: await linked(failed, { evidence: { choice: false, ...aheadOfCard, runStatus: null } }),
      blockedRead: await linked(failed, { evidence: { choice: false, ...aheadOfCard, runStatus: "blocked" } }),
      shapelessMemory: await linked(kalyanchik, { evidence: { ...guestOnly, noChoiceBefore: "true" } }),
    };
    const seen = {
      confirmed: await linked(kalyanchik),
      confirmedPartial: await linked(partial, { evidence: { runStatus: "partial" } }),
      confirmedUnpriced: await linked(kalyanchik, { evidence: { ...guestOnly, choice: false } }),
      remembered: await linked(kalyanchik, { evidence: { ...guestOnly, noChoiceBefore: true } }),
      rememberedByUnconfirmed: await linked(failed, { evidence: { ...guestOnly, noChoiceBefore: true, ...aheadOfCard, priceCheckedAt: null, runStatus: null } }),
      colourLinked: await linked(kalyanchik, { options: hoseOptions, evidence: guestOnly }, "Синій"),
    };
    const stays = {
      choiceOverMemory: await linked(kalyanchik, { evidence: { ...guestOnly, choice: true, noChoiceBefore: true } }),
      unliftedOverMemory: await linked(failed, { evidence: { choice: false, choiceBefore: true, noChoiceBefore: true, ...aheadOfCard, runStatus: null } }),
      listedOverMemory: await linked(kalyanchik, { options: hoseOptions, evidence: { ...guestOnly, noChoiceBefore: true } }),
    };
    const foreign = await linked(kalyanchik, { evidence: { ...guestOnly, noChoiceBefore: true, externalId: "1" } });
    const everything = [...Object.values(unseen), ...Object.values(seen), ...Object.values(stays), foreign];
    const result = await resolveProducts(everything.map((entry) => entry.product));
    const reasons = (cases) =>
      Object.fromEntries(
        Object.entries(cases).map(([name, { product }]) => {
          const candidate = candidateOf(result, product);
          return [name, [manualOf(result, product).reason, candidate.reason, candidate.detail]];
        })
      );

    assert.deepEqual(reasons(unseen), Object.fromEntries(Object.keys(unseen).map((name) => [name, ["no-eligible-source", "dealer-card-unchecked", null]])));
    for (const { product, card } of Object.values(unseen)) {
      const entry = manualOf(result, product);
      const [candidate] = entry.candidates;
      assert.deepEqual([candidate.source, candidate.url, candidate.option, candidate.warnings], ["kalyanchik", card.url, null, []]);
      assert.deepEqual(Object.keys(candidate).sort(), ["detail", "itemId", "option", "reason", "source", "supplierId", "url", "warnings"]);
      assert.deepEqual(entry.referenceOffers, []);
    }
    assert.deepEqual(
      Object.fromEntries(
        Object.entries(seen).map(([name, { product }]) => {
          const offer = offerOf(result, product);
          return [name, [offer.option, offer.currentCostKop, offer.previousCostKop, offer.priceScope]];
        })
      ),
      {
        confirmed: [null, 13000, null, "variant"],
        confirmedPartial: [null, 13000, null, "variant"],
        confirmedUnpriced: [null, null, 13000, "unknown"],
        remembered: [null, null, 13000, "unknown"],
        rememberedByUnconfirmed: [null, null, 13000, "unknown"],
        colourLinked: ["Синій", null, 13000, "unknown"],
      }
    );
    assert.deepEqual(reasons(stays), Object.fromEntries(Object.keys(stays).map((name) => [name, ["no-eligible-source", "variant-required", null]])));
    assert.deepEqual(reasons({ foreign }), { foreign: ["no-eligible-source", "unknown", "identity-unconfirmed"] });
  });

  await t.test("another dealer and own stock are not held by a dealer card nobody saw as a dealer", async () => {
    const guestOnly = { choice: null, priceCheckedAt: null, checkedCostKop: null, priceScope: "unknown" };
    const { product, card: unseenCard } = await linked(kalyanchik, { costPrice: 500, evidence: guestOnly });
    const stormCard = await createCard(storm, { costPrice: 800, evidence: { stormSku: "ST-15", choice: null } });
    await link(product, stormCard);
    const { product: beside } = await linked(kalyanchik, { costPrice: 300 });
    const { product: stocked, card: stockedCard } = await linked(kalyanchik, { evidence: guestOnly }, null, { stock: 5 });
    await setOwnStock(strapi, { product: stocked.documentId, ownStock: true });
    const result = await resolveProducts([product, beside, stocked]);
    const rejection = (card, position) => ({
      positions: [position],
      source: "kalyanchik",
      supplierId: kalyanchik.documentId,
      itemId: card.documentId,
      option: null,
      url: card.url,
      reason: "dealer-card-unchecked",
      detail: null,
      warnings: [],
    });

    assert.deepEqual(result.manual, []);
    assert.deepEqual(
      groupOf(result, product).offers.map((offer) => [offer.source, offer.model, offer.currentCostKop, offer.priceScope]),
      [["storm", "ST-15", 80000, "variant"]],
      "the dealer whose card needs no dealer view is bought from"
    );
    assert.deepEqual(groupOf(result, product).rejected, [rejection(unseenCard, 1)]);
    assert.deepEqual(groupOf(result, beside).offers.map((offer) => [offer.source, offer.currentCostKop]), [["kalyanchik", 30000]]);
    assert.deepEqual(groupOf(result, stocked).offers.map((offer) => offer.source), ["own"]);
    assert.deepEqual([groupOf(result, stocked).rejected, groupOf(result, stocked).referenceOffers], [[rejection(stockedCard, 3)], []]);
    assert.deepEqual(
      sourceDemand(result.groups.map((group) => ({ group, offer: group.offers[0] }))).map((entry) => [entry.source, entry.quantity]),
      [["storm", 1], ["kalyanchik", 1], ["own", 1]],
      "nothing is ordered from the card that was sent to a manual check"
    );
  });

  await t.test("a colour needs one exact available option and keeps its own SKU", async () => {
    const table = { priceScope: "card", tableCheckedAt: READ, colors: hoseColors };
    const colour = (cardFields, option = "Синій") => linked(kalyanchik, { options: hoseOptions, evidence: table, ...cardFields }, option);
    const cases = {
      verified: await colour({}),
      neighbour: await colour({ evidence: { ...table, colors: [{ optionId: "7", name: "Синій", colorSku: "B-01", skuStatus: "verified" }] } }),
      missing: await colour({ evidence: { ...table, colors: [{ optionId: "7", name: "Синій", colorSku: null, skuStatus: "missing" }] } }),
      review: await colour({ evidence: { ...table, colors: [{ optionId: "7", name: "Синій", colorSku: null, skuStatus: "review" }] } }),
      tableNotRead: await colour({ evidence: { ...table, tableCheckedAt: null } }),
      tableReadBeforeRun: await colour({ evidence: { ...table, tableCheckedAt: new Date(FULL.getTime() - 1).toISOString() } }),
      otherOptionId: await colour({ evidence: { ...table, colors: [{ optionId: "8", name: "Синій", colorSku: "817", skuStatus: "verified" }] } }),
      twoRows: await colour({ evidence: { ...table, colors: [hoseColors[0], { optionId: null, name: "синій ", colorSku: "X-1", skuStatus: "verified" }] } }),
      notInTable: await colour({ evidence: { ...table, colors: [hoseColors[1]] } }),
      staleTable: await colour({ evidence: { ...table, runAt: new Date(FULL.getTime() - DAY).toISOString() } }),
      colourPrices: await colour({ evidence: { ...table, priceScope: "variantRequired" } }),
      unclearPrice: await colour({ evidence: { ...table, priceScope: "unknown" } }),
      singleVariant: await linked(kalyanchik),
    };
    const result = await resolveProducts(Object.values(cases).map((entry) => entry.product));
    const seen = Object.fromEntries(
      Object.entries(cases).map(([name, { product }]) => {
        const offer = offerOf(result, product);
        return [name, [offer.option, offer.colorSku, offer.skuStatus, offer.tableCheckedAt, offer.currentCostKop, offer.priceScope]];
      })
    );

    assert.deepEqual(result.manual, []);
    assert.deepEqual(seen, {
      verified: ["Синій", "00817-B", "verified", READ, 13000, "card"],
      neighbour: ["Синій", "B-01", "verified", READ, 13000, "card"],
      missing: ["Синій", null, "missing", READ, 13000, "card"],
      review: ["Синій", null, "review", READ, 13000, "card"],
      tableNotRead: ["Синій", null, "review", null, 13000, "card"],
      tableReadBeforeRun: ["Синій", null, "review", null, 13000, "card"],
      otherOptionId: ["Синій", null, "review", READ, 13000, "card"],
      twoRows: ["Синій", null, "review", READ, 13000, "card"],
      notInTable: ["Синій", null, "review", READ, 13000, "card"],
      staleTable: ["Синій", null, "review", null, null, "unknown"],
      colourPrices: ["Синій", "00817-B", "verified", READ, null, "variantRequired"],
      unclearPrice: ["Синій", "00817-B", "verified", READ, null, "unknown"],
      singleVariant: [null, null, null, null, 13000, "variant"],
    });
    assert.deepEqual(offerOf(result, cases.colourPrices.product).previousCostKop, null, "a shared price that needs a colour check is not a figure");
  });

  await t.test("a Storm code comes only from the current check", async () => {
    const cases = {
      current: await linked(storm, { model: "OLD-1", evidence: { stormSku: " ST-09 " } }),
      vanished: await linked(storm, { model: "OLD-2", evidence: { stormSku: null } }),
      pageNotReread: await linked(storm, { model: "OLD-3", lastSeenAt: TARGETED_SEEN, evidence: { runAt: TARGETED.toISOString(), priceCheckedAt: TARGETED_READ, stormSku: "OLD-3" } }),
      staleCheck: await linked(storm, { model: "OLD-4", evidence: { runAt: new Date(FULL.getTime() - DAY).toISOString(), stormSku: "OLD-4" } }),
      noEvidence: await linked(storm, { model: "OLD-5", evidence: null }),
    };
    const supplier = await strapi.db.query(SUPPLIER_UID).update({ where: { id: storm.id }, data: { lastRunAt: LATER, lastRunStatus: "ok" } });
    assert.equal(supplier.lastRunStatus, "ok");
    const result = await resolveProducts(Object.values(cases).map((entry) => entry.product));
    const seen = Object.fromEntries(
      Object.entries(cases).map(([name, { product }]) => [name, [offerOf(result, product).model, groupOf(result, product).warnings]])
    );

    assert.deepEqual(seen, {
      current: ["ST-09", []],
      vanished: [null, ["storm-sku-missing"]],
      pageNotReread: [null, ["storm-sku-missing"]],
      staleCheck: [null, ["storm-sku-missing"]],
      noEvidence: [null, ["storm-sku-missing"]],
    });
    assert.doesNotMatch(JSON.stringify([result.groups, result.manual]), /OLD-\d/, "an old code appears nowhere in the result");
    assert.deepEqual(
      Object.values(cases).map(({ product }) => [offerOf(result, product).option, offerOf(result, product).colorSku, offerOf(result, product).skuStatus]),
      Object.values(cases).map(() => [null, null, null])
    );
    await strapi.db.query(SUPPLIER_UID).update({ where: { id: storm.id }, data: { lastRunAt: FULL, lastRunStatus: "ok" } });
  });

  await t.test("only a plain HTTPS card link of the supplier host is kept", async () => {
    const urls = {
      plain: (id) => `https://opt.kalyanchik.ua/${id}_shlang/`,
      http: (id) => `http://opt.kalyanchik.ua/${id}_shlang/`,
      otherHost: (id) => `https://opt.kalyanchik.ua.example.com/${id}_shlang/`,
      retailHost: (id) => `https://kalyanchik.ua/uk/${id}_shlang/`,
      credentials: (id) => `https://user:secret@opt.kalyanchik.ua/${id}_shlang/`,
      port: (id) => `https://opt.kalyanchik.ua:8443/${id}_shlang/`,
      query: (id) => `https://opt.kalyanchik.ua/${id}_shlang/?token=secret`,
      emptyQuery: (id) => `https://opt.kalyanchik.ua/${id}_shlang/?`,
      fragment: (id) => `https://opt.kalyanchik.ua/${id}_shlang/#token`,
      otherCard: (id) => `https://opt.kalyanchik.ua/${Number(id) + 1}_red/`,
      login: () => "https://opt.kalyanchik.ua/login/",
      category: () => "https://opt.kalyanchik.ua/kaljany/kalny-hornet/",
      unnumbered: () => "https://opt.kalyanchik.ua/shlang-hornet/",
      nested: (id) => `https://opt.kalyanchik.ua/kaljany/${id}_shlang/`,
      otherLanguage: (id) => `https://opt.kalyanchik.ua/uk/${id}_shlang/`,
      root: () => "https://opt.kalyanchik.ua/",
      script: () => "javascript:alert(1)",
      relative: (id) => `/${id}_shlang/`,
      missing: () => null,
    };
    const cases = {};
    for (const [name, url] of Object.entries(urls)) {
      const externalId = String(30000 + (sequence += 1));
      cases[name] = { ...(await linked(kalyanchik, { externalId, url: url(externalId) })), url: url(externalId) };
    }
    const result = await resolveProducts(Object.values(cases).map((entry) => entry.product));
    const seen = Object.fromEntries(
      Object.entries(cases).map(([name, { product }]) => [name, [offerOf(result, product).url, groupOf(result, product).warnings]])
    );

    assert.deepEqual(seen, {
      plain: [cases.plain.url, []],
      ...Object.fromEntries(Object.keys(urls).filter((name) => name !== "plain").map((name) => [name, [null, ["check-link"]]])),
    });
    assert.doesNotMatch(JSON.stringify(result), /secret|example\.com|javascript|login/);

    const { product, card } = await linked(kalyanchik, { url: "https://opt.kalyanchik.ua/login/", inStock: false });
    const rejected = candidateOf(await resolveProducts([product]), product);
    assert.deepEqual(
      [rejected.itemId, rejected.url, rejected.reason, rejected.warnings],
      [card.documentId, null, "out", ["check-link"]],
      "a card that is only shown keeps the note about its dropped link"
    );
  });

  await t.test("a card link without a number is kept only where the supplier has such cards", async () => {
    const retail = await createSupplier("kalyanchik-retail", { priority: 30 });
    const stormUrls = {
      slug: "https://www.stormhookah.com.ua/kolba-ukraina-drop-tonovana-9-sht-iashch-4583349312",
      slugWithLanguageMark: "https://www.stormhookah.com.ua/kalian-aroma-charlie-black-4583349185-uk",
      slugWithCounter: "https://www.stormhookah.com.ua/amotion-pedal-rx-pearl-mundshtuk-dlia-kaliana-4583349265-1",
      about: "https://www.stormhookah.com.ua/pro-nas",
      aboutOld: "https://www.stormhookah.com.ua/about_us",
      delivery: "https://www.stormhookah.com.ua/delivery",
      deliveryInfo: "https://www.stormhookah.com.ua/informatsiia-pro-dostavku",
      privacy: "https://www.stormhookah.com.ua/polityka-konfidentsiinosti",
      terms: "https://www.stormhookah.com.ua/uhoda-korystuvacha",
      wholesale: "https://www.stormhookah.com.ua/optovym-kliientam-stormhookah",
      news: "https://www.stormhookah.com.ua/novynky",
      section: "https://www.stormhookah.com.ua/kaliany-uk",
      subsection: "https://www.stormhookah.com.ua/kaliany-uk/kaliany-totem",
      sectionInCapitals: "https://www.stormhookah.com.ua/Pro-Nas",
      image: "https://www.stormhookah.com.ua/image/cache/catalog/storm%20hookah/Storm%20Mini/IMG_4094-1000x1000.JPG",
      root: "https://www.stormhookah.com.ua/",
      script: "https://www.stormhookah.com.ua/index.php",
      bareHost: "https://stormhookah.com.ua/kolba-ukraina-drop-tonovana-9-sht-iashch-4583349312",
      otherLanguage: "https://www.stormhookah.com.ua/ru/kolba-ukraina-drop-tonovana-9-sht-iashch-4583349312",
      query: "https://www.stormhookah.com.ua/index.php?route=account/account",
    };
    const cases = {};
    for (const [name, url] of Object.entries(stormUrls)) cases[name] = await linked(storm, { url, evidence: { stormSku: "ST-40" } });
    const retailUrls = {
      slug: "https://kalyanchik.ua/uk/kaljan-hornet-ember/",
      slugOfColours: "https://kalyanchik.ua/uk/kalyan-yahya-tube/",
      root: "https://kalyanchik.ua/uk/",
      noLanguage: "https://kalyanchik.ua/kaljan-hornet-ember/",
      contacts: "https://kalyanchik.ua/uk/contact-us/",
      sitemap: "https://kalyanchik.ua/uk/sitemap.xml",
      delivery: "https://kalyanchik.ua/uk/delivery/",
      returns: "https://kalyanchik.ua/uk/obmen-vozvrat/",
      news: "https://kalyanchik.ua/uk/news/",
      about: "https://kalyanchik.ua/uk/o-magazine2/",
      partners: "https://kalyanchik.ua/uk/zarabatyvaj-s-kaljanchik/",
      section: "https://kalyanchik.ua/uk/kaljany/",
      subsection: "https://kalyanchik.ua/uk/kaljany/kaljany-hornet/",
      brand: "https://kalyanchik.ua/uk/kaljany/karma",
      otherSection: "https://kalyanchik.ua/uk/accessories/schiptsy/",
    };
    // Every refused address is one the saved pages of that site link to, every kept one a product address in them.
    const savedPages = (site) =>
      readdirSync(new URL(`./fixtures/supplier-watch/${site}/`, import.meta.url))
        .map((name) => fixture(`${site}/${name}`))
        .join("\n");
    const linkedFrom = (html, url) => {
      const { pathname } = new URL(url);
      return [url, pathname, pathname.slice(1)].some((href) => html.includes(`href="${href}"`));
    };
    const unlisted = new Set(["sectionInCapitals", "root", "script", "bareHost", "otherLanguage", "query", "noLanguage"]);
    for (const [site, urls] of [["storm", stormUrls], ["kalyanchik-retail", retailUrls]]) {
      const html = savedPages(site);
      for (const [name, url] of Object.entries(urls)) {
        if (!unlisted.has(name)) assert.ok(linkedFrom(html, url), `${site} ${name} is an address the saved pages link to`);
      }
    }
    assert.equal(
      stormAdapter.parseProduct(fixture("storm/product-in-stock.html"), "https://www.stormhookah.com.ua/kalian-storm-hookah-mini-dark-crystal-glass-82c-4583349258").externalId,
      "1217",
      "the number that ends a Storm address is not the card's ID"
    );
    const shown = {};
    for (const [name, url] of Object.entries(retailUrls)) shown[name] = await linked(retail, { url, evidence: null });
    const listedCards = [
      ...new Set(
        ["listing-first-page", "listing-last-page", "dealer-listing-first-page", "dealer-listing-last-page"].flatMap((name) =>
          stormAdapter.parseListing(fixture(`storm/${name}.html`), "https://www.stormhookah.com.ua/kaliany-uk").items.map((item) => item.url)
        )
      ),
    ];
    assert.ok(listedCards.length > 40, `the saved listings show ${listedCards.length} cards`);
    const listed = [];
    for (const url of listedCards) listed.push(await linked(storm, { url, evidence: { stormSku: "ST-41" } }));
    const result = await resolveProducts([...Object.values(cases), ...Object.values(shown), ...listed].map((entry) => entry.product));
    assert.deepEqual(
      listed.map(({ product }) => [offerOf(result, product).url, groupOf(result, product).warnings]),
      listedCards.map((url) => [url, []]),
      "every card the saved listings show keeps its link"
    );

    assert.deepEqual(
      Object.fromEntries(
        Object.entries(cases).map(([name, { product }]) => [name, [offerOf(result, product).url, groupOf(result, product).warnings]])
      ),
      {
        ...Object.fromEntries(Object.keys(stormUrls).map((name) => [name, name.startsWith("slug") ? [stormUrls[name], []] : [null, ["check-link"]]])),
      }
    );
    assert.deepEqual(
      Object.fromEntries(
        Object.entries(shown).map(([name, { product }]) => {
          const candidate = candidateOf(result, product);
          return [name, [candidate.reason, candidate.url, candidate.warnings]];
        })
      ),
      Object.fromEntries(
        Object.keys(retailUrls).map((name) => [
          name,
          name.startsWith("slug") ? ["retail-only", retailUrls[name], []] : ["retail-only", null, ["check-link"]],
        ])
      )
    );
    assert.doesNotMatch(JSON.stringify(result), /pro-nas|about_us|contact-us|sitemap|kaliany-uk|obmen-vozvrat/);
  });
});

test("procurement offers keep report suppliers informational", { skip: SKIP_REASON }, async () => {
  const storm = await createSupplier("stormhookah", { priority: 20 });
  const report = await createSupplier("kalyanchik-opt", { priority: 10, mode: "report" });
  const cheaper = await createCard(report, { costPrice: 500 });
  const dearer = await createCard(storm, { costPrice: 800, evidence: { stormSku: "ST-20" } });
  const both = await createProduct();
  await link(both, cheaper);
  await link(both, dearer);
  const reportOnly = await createProduct();
  await link(reportOnly, cheaper);
  const staleReport = await linked(report, { lastSeenAt: new Date(FULL.getTime() - DAY), lastPageAt: new Date(FULL.getTime() - DAY) });
  await link(staleReport.product, dearer);
  const soldOutReport = await linked(report, { inStock: false });

  const result = await resolveProducts([both, reportOnly, staleReport.product, soldOutReport.product]);
  const group = groupOf(result, both);

  assert.deepEqual(group.offers.map((o) => o.source), ["storm"]);
  assert.deepEqual(group.referenceOffers.map((o) => o.source), ["kalyanchik"]);
  assert.deepEqual(group.offers.map((o) => o.currentCostKop), [80000]);
  assert.deepEqual(group.referenceOffers.map((o) => [o.reason, o.currentCostKop, o.url, o.itemId]), [
    ["supplier-report-mode", 50000, cheaper.url, cheaper.documentId],
  ]);
  assert.deepEqual(Object.keys(group.referenceOffers[0]).sort(), [...OFFER_KEYS, "reason", "warnings"].sort());
  assert.deepEqual(group.referenceOffers[0].warnings, []);
  assert.deepEqual(group.rejected, [], "a fresh report source is a reference, not a rejection");

  const alone = manualOf(result, reportOnly);
  assert.deepEqual([alone.reason, alone.candidates], ["no-eligible-source", []]);
  assert.deepEqual(alone.referenceOffers.map((o) => [o.source, o.reason, o.currentCostKop]), [["kalyanchik", "supplier-report-mode", 50000]]);

  const stale = groupOf(result, staleReport.product);
  assert.deepEqual([sources(stale.offers), stale.referenceOffers], [["storm"], []], "a stale card is not a fresh offer");
  assert.deepEqual(stale.rejected.map((entry) => [entry.source, entry.reason, entry.detail]), [["kalyanchik", "unknown", "not-seen-this-run"]]);

  const soldOut = manualOf(result, soldOutReport.product);
  assert.deepEqual([soldOut.reason, soldOut.referenceOffers], ["no-eligible-source", []]);
  assert.deepEqual(soldOut.candidates.map((entry) => [entry.reason, entry.detail]), [["out", "supplier-out-of-stock"]]);

  const unlinkedReport = await linked(report, { costPrice: 510, url: "https://opt.kalyanchik.ua/login/" });
  const twin = await createProduct();
  await productRows(twin).update({ od_id: reportOnly.odId });
  const unsettled = await resolve(
    await insertOrder([
      lineOf(reportOnly, 1, { compositeId: both.compositeId }),
      lineOf(unlinkedReport.product, 1, { compositeId: staleReport.product.compositeId }),
      lineOf(reportOnly, 1, { compositeId: "" }),
    ])
  );
  const shown = (entry) => [
    entry.reason,
    entry.key,
    entry.candidates.map((c) => [c.productKey, c.matchedBy, c.source, c.reason, c.detail]),
    entry.referenceOffers.map((o) => [o.productKey, o.matchedBy, o.source, o.itemId, o.reason, o.currentCostKop, o.url, o.warnings]),
  ];
  const cheaperOf = (product, matchedBy) => [product.documentId, matchedBy, "kalyanchik", cheaper.documentId, "supplier-report-mode", 50000, cheaper.url, []];

  assert.deepEqual(unsettled.groups, [], "a line whose keys name two products is never resolved from a reference");
  assert.deepEqual(shown(unsettled.manual[0]), [
    "identity-conflict",
    null,
    [[both.documentId, ["compositeId"], "storm", null, null]],
    [cheaperOf(reportOnly, ["odId"]), cheaperOf(both, ["compositeId"])],
  ]);
  assert.deepEqual(
    shown(unsettled.manual[1]),
    [
      "identity-conflict",
      null,
      [
        [staleReport.product.documentId, ["compositeId"], "storm", null, null],
        [staleReport.product.documentId, ["compositeId"], "kalyanchik", "unknown", "not-seen-this-run"],
      ],
      [[unlinkedReport.product.documentId, ["odId"], "kalyanchik", unlinkedReport.card.documentId, "supplier-report-mode", 51000, null, ["check-link"]]],
    ],
    "a report card keeps the note about its dropped link"
  );
  assert.deepEqual(shown(unsettled.manual[2]), [
    "product-ambiguous",
    null,
    [],
    [cheaperOf(reportOnly, ["odId"])],
  ]);
  assert.deepEqual(
    Object.keys(unsettled.manual[0].referenceOffers[0]).sort(),
    [...OFFER_KEYS, "matchedBy", "productKey", "reason", "warnings"].sort()
  );
  assert.doesNotMatch(JSON.stringify(unsettled), /login/);
});

test("procurement offers separate own stock references", { skip: SKIP_REASON }, async (t) => {
  const kalyanchik = await createSupplier("kalyanchik-opt", { priority: 10 });
  const storm = await createSupplier("stormhookah", { priority: 20 });
  const report = await createSupplier("kalyanchik-opt", { priority: 30, mode: "report" });
  const setPrices = async (product, { published, drafts }) => {
    await productRows(product).whereNotNull("published_at").update({ purchase_price: published });
    for (const [locale, price] of Object.entries(drafts)) {
      await productRows(product).where("locale", locale).whereNull("published_at").update({ purchase_price: price });
    }
  };
  const ownProduct = async () => {
    const product = await f.createProduct({ name: `Склад ${(sequence += 1)}`, ruName: `Склад ${sequence}`, stock: 5 });
    await setOwnStock(strapi, { product: product.documentId, ownStock: true });
    return product;
  };

  await t.test("fresh dealer links of an own product are references only", async () => {
    const stormCard = await createCard(storm, { costPrice: 800, evidence: { stormSku: "ST-30" } });
    const optCard = await createCard(kalyanchik, { costPrice: 900 });
    const reportCard = await createCard(report, { costPrice: 700 });
    const product = await ownProduct();
    for (const card of [stormCard, optCard, reportCard]) await link(product, card);
    await setPrices(product, { published: 500, drafts: { uk: 450, ru: 450 } });
    const order = await insertOrder([lineOf(product)]);

    const own = (await resolve(order)).groups[0];
    assert.deepEqual(own.offers.map((x) => x.source), ["own"]);
    assert.equal(own.referenceOffers.length, 3);
    assert.deepEqual(own.referenceOffers.map((x) => [x.source, x.reason, x.currentCostKop]), [
      ["kalyanchik", "own-stock", 90000],
      ["storm", "own-stock", 80000],
      ["kalyanchik", "supplier-report-mode", 70000],
    ]);
    assert.equal(own.offers[0].purchasePriceKop, 45000);
    assert.deepEqual(own.offers[0], {
      source: "own",
      supplierId: null,
      priority: null,
      itemId: null,
      model: null,
      option: null,
      colorSku: null,
      skuStatus: null,
      url: null,
      checkedAt: null,
      priceCheckedAt: null,
      tableCheckedAt: null,
      priceScope: null,
      currentCostKop: null,
      previousCostKop: null,
      purchasePriceKop: 45000,
      keepCost: false,
    });
    assert.deepEqual([own.warnings, own.rejected], [[], []]);

    assert.deepEqual(own.referenceOffers.map((x) => x.warnings), [[], [], []]);

    const unsafe = "https://opt.kalyanchik.ua/login/";
    for (const card of [optCard, reportCard]) await strapi.documents(SUPPLIER_ITEM_UID).update({ documentId: card.documentId, data: { url: unsafe } });
    await strapi.documents(SUPPLIER_ITEM_UID).update({
      documentId: stormCard.documentId,
      data: { dealerEvidence: { ...stormCard.dealerEvidence, stormSku: null } },
    });
    const flagged = (await resolve(order)).groups[0];
    assert.deepEqual(flagged.referenceOffers.map((x) => [x.source, x.reason, x.url, x.model, x.warnings]), [
      ["kalyanchik", "own-stock", null, optCard.model, ["check-link"]],
      ["storm", "own-stock", stormCard.url, null, ["storm-sku-missing"]],
      ["kalyanchik", "supplier-report-mode", null, reportCard.model, ["check-link"]],
    ]);
    assert.deepEqual(flagged.warnings, [], "a note about a reference card stays with that card");
    const reportOnly = await createProduct();
    await link(reportOnly, reportCard);
    const shown = manualOf(await resolveProducts([reportOnly]), reportOnly);
    assert.deepEqual(shown.referenceOffers.map((x) => [x.url, x.warnings]), [[null, ["check-link"]]]);

    await strapi.documents(SUPPLIER_ITEM_UID).update({ documentId: reportCard.documentId, data: { state: "gone", stateBeforeGone: "linked" } });
    const two = (await resolve(order)).groups[0];
    assert.deepEqual(two.offers.map((x) => x.source), ["own"]);
    assert.equal(two.referenceOffers.length, 2);

    await strapi.documents(SUPPLIER_ITEM_UID).update({ documentId: stormCard.documentId, data: { inStock: false } });
    const one = (await resolve(order)).groups[0];
    assert.deepEqual([sources(one.offers), sources(one.referenceOffers)], [["own"], ["kalyanchik"]]);
    assert.deepEqual(one.rejected.map((entry) => [entry.source, entry.reason, entry.detail]), [
      ["storm", "out", "supplier-out-of-stock"],
      ["kalyanchik", "out", "supplier-gone"],
    ]);
  });

  const priceCases = async (makeProduct, read) => {
    const cases = {
      draftWins: { published: 500, drafts: { uk: 450, ru: 450 } },
      oneDraftFilled: { published: 500, drafts: { uk: 450, ru: null } },
      draftsDiffer: { published: 500, drafts: { uk: 450, ru: 470 } },
      publishedOnly: { published: 500, drafts: { uk: null, ru: null } },
      zeroDraft: { published: 500, drafts: { uk: 0, ru: 0 } },
      zeroOneDraft: { published: 500, drafts: { uk: 0, ru: null } },
      zeroAndCost: { published: 500, drafts: { uk: 0, ru: 450 } },
      zeroPublished: { published: 0, drafts: { uk: null, ru: null } },
      none: { published: null, drafts: { uk: null, ru: null } },
    };
    const products = {};
    for (const [name, prices] of Object.entries(cases)) {
      products[name] = await makeProduct();
      await setPrices(products[name], prices);
    }
    const publishedDiffer = await makeProduct();
    await setPrices(publishedDiffer, { published: 500, drafts: { uk: null, ru: null } });
    await productRows(publishedDiffer).where("locale", "ru").whereNotNull("published_at").update({ purchase_price: 510 });
    products.publishedDiffer = publishedDiffer;
    const result = await resolveProducts(Object.values(products));
    return Object.fromEntries(Object.entries(products).map(([name, product]) => [name, read(result, product)]));
  };
  const expected = {
    draftWins: [45000, []],
    oneDraftFilled: [45000, []],
    draftsDiffer: [null, ["purchase-price-conflict"]],
    publishedOnly: [50000, []],
    zeroDraft: [0, []],
    zeroOneDraft: [0, []],
    zeroAndCost: [null, ["purchase-price-conflict"]],
    zeroPublished: [0, []],
    none: [null, []],
    publishedDiffer: [null, ["purchase-price-conflict"]],
  };

  await t.test("the draft cost of an own product wins and differing drafts need a check", async () => {
    const seen = await priceCases(ownProduct, (result, product) => [offerOf(result, product).purchasePriceKop, groupOf(result, product).warnings]);
    assert.deepEqual(seen, expected);
  });

  await t.test("a kept-cost brand takes the manual cost and keeps the site price apart", async () => {
    const swipeCard = await createCard(kalyanchik, { name: "Безтютюнова суміш Swipe Mango 50 г", brand: null, costPrice: 300 });
    const brandCard = await createCard(storm, { name: "Mango 50", brand: "SWIPE", costPrice: 320, evidence: { stormSku: "SW-1" } });
    const swipe = async () => {
      const product = await f.createProduct({ name: `Суміш ${(sequence += 1)}`, ruName: `Смесь ${sequence}` });
      await link(product, swipeCard);
      return product;
    };
    const seen = await priceCases(swipe, (result, product) => {
      const offer = offerOf(result, product);
      assert.deepEqual([offer.source, offer.keepCost, offer.currentCostKop, offer.previousCostKop], ["kalyanchik", true, 30000, null]);
      return [offer.purchasePriceKop, groupOf(result, product).warnings];
    });
    assert.deepEqual(seen, expected);

    const byBrand = await createProduct();
    await link(byBrand, brandCard);
    await setPrices(byBrand, { published: 600, drafts: { uk: 600 } });
    const ordinary = await linked(kalyanchik, { name: "Чаша Swipeout", brand: "Hornet" });
    await setPrices(ordinary.product, { published: 600, drafts: { uk: 600 } });
    const result = await resolveProducts([byBrand, ordinary.product]);
    assert.deepEqual(
      [offerOf(result, byBrand), offerOf(result, ordinary.product)].map((o) => [o.keepCost, o.purchasePriceKop, o.currentCostKop]),
      [
        [true, 60000, 32000],
        [false, null, 13000],
      ]
    );
  });

  await t.test("a kept-cost product is costed by its manual cost at every dealer", async () => {
    const NO_COST = { published: null, drafts: { uk: null, ru: null } };
    const twoCards = async ({ name = `Суміш ${(sequence += 1)}`, first = {}, second = {}, prices = { published: 600, drafts: { uk: 600, ru: 600 } } }) => {
      const product = await f.createProduct({ name, ruName: name });
      await link(product, await createCard(kalyanchik, { name: "Mango 50 г", brand: null, costPrice: 290, ...first }));
      await link(product, await createCard(storm, { name: "Mango 50", brand: null, costPrice: 300, evidence: { stormSku: "MG-50" }, ...second }));
      await setPrices(product, prices);
      return product;
    };
    const planOf = async (product) => {
      const result = await resolve(await insertOrder([lineOf(product, 1, { price: 800 })]));
      const { primary, alternative } = allocate(result, packingFees(strapi, { kalyanchik: 0, storm: 0 }));
      const [row] = primary.lists.flatMap((list) => list.rows);
      return { group: groupOf(result, product), primary, alternative, row };
    };
    const marksOf = ({ group }) => group.offers.map((offer) => [offer.source, offer.keepCost, offer.purchasePriceKop, offer.currentCostKop]);
    const paidOf = ({ row, primary }) => [
      row.offer.source,
      row.offer.purchaseKop,
      row.offer.costKop,
      row.offer.quality,
      row.offer.reason,
      primary.totals.purchaseKop,
      primary.totals.marginKop,
    ];
    const keptAtBoth = (manualKop) => [
      ["kalyanchik", true, manualKop, 29000],
      ["storm", true, manualKop, 30000],
    ];
    const estimate = ["kalyanchik", null, 60000, "estimated", "accounting-estimate", null, 20000];

    const oneDealer = await planOf(await twoCards({ first: { brand: "Swipe" } }));
    assert.deepEqual(marksOf(oneDealer), keptAtBoth(60000));
    assert.deepEqual(paidOf(oneDealer), estimate);
    assert.deepEqual(oneDealer.primary.totals.details.purchaseKop.missing.map((entry) => entry.reason), ["kept-cost-payment-unknown"]);
    const backup = oneDealer.row.backupOffer;
    assert.deepEqual(
      [backup.source, backup.keepCost, backup.unitCostKop, backup.purchaseKop, backup.quality, backup.currentCostKop, backup.priceCheckedAt],
      ["storm", true, 60000, null, "estimated", 30000, READ],
      "a fresh site price of the other dealer is shown and is not a payment"
    );
    assert.equal(oneDealer.alternative, null);

    const promo = await planOf(await twoCards({ first: { costPrice: 1 }, second: { name: "Суміш SWIPE Mango 50" } }));
    assert.deepEqual(marksOf(promo), [
      ["kalyanchik", true, 60000, 100],
      ["storm", true, 60000, 30000],
    ]);
    assert.deepEqual(paidOf(promo), estimate, "a promo price at the dealer without the brand mark is not a purchase");

    const ours = await planOf(await twoCards({ name: `Безтютюнова суміш Swipe Mango ${(sequence += 1)}` }));
    assert.deepEqual(marksOf(ours), keptAtBoth(60000));
    assert.deepEqual(paidOf(ours), estimate);

    const differingDrafts = { published: 600, drafts: { uk: 600, ru: 0 } };
    const ordinary = await planOf(await twoCards({ name: `Чаша Swipeout ${(sequence += 1)}`, second: { name: "Чаша Swipeout" }, prices: differingDrafts }));
    assert.deepEqual([marksOf(ordinary), ordinary.group.warnings], [
      [
        ["kalyanchik", false, null, 29000],
        ["storm", false, null, 30000],
      ],
      [],
    ]);
    assert.deepEqual(paidOf(ordinary), ["kalyanchik", 29000, 29000, "confirmed", null, 29000, 51000]);

    const unknown = await planOf(await twoCards({ second: { brand: "Swipe" }, prices: NO_COST }));
    assert.deepEqual([marksOf(unknown), unknown.group.warnings], [keptAtBoth(null), []]);
    assert.deepEqual(paidOf(unknown), ["kalyanchik", null, null, "unknown", "purchase-price-missing", null, null]);

    const differing = await planOf(await twoCards({ first: { brand: "Swipe" }, prices: differingDrafts }));
    assert.deepEqual([marksOf(differing), differing.group.warnings], [keptAtBoth(null), ["purchase-price-conflict"]]);
    assert.deepEqual(paidOf(differing), ["kalyanchik", null, null, "unknown", "purchase-price-conflict", null, null]);

    const free = await planOf(await twoCards({ first: { brand: "Swipe" }, prices: { published: 600, drafts: { uk: 0, ru: 0 } } }));
    assert.deepEqual(marksOf(free), keptAtBoth(0));
    assert.deepEqual(paidOf(free), ["kalyanchik", null, 0, "estimated", "accounting-estimate", null, 80000]);

    const reported = await twoCards({ second: { inStock: false } });
    await link(reported, await createCard(report, { name: "Swipe Mango 50 г", brand: "Swipe", costPrice: 280 }));
    const reportOnly = await planOf(reported);
    assert.deepEqual(marksOf(reportOnly), [["kalyanchik", false, null, 29000]]);
    assert.deepEqual(reportOnly.group.referenceOffers.map((offer) => [offer.reason, offer.keepCost, offer.purchasePriceKop]), [
      ["supplier-report-mode", true, 60000],
    ]);
    assert.deepEqual(paidOf(reportOnly), ["kalyanchik", 29000, 29000, "confirmed", null, 29000, 51000]);

    const rejected = await planOf(await twoCards({ second: { brand: "Swipe", inStock: false } }));
    assert.deepEqual([marksOf(rejected), rejected.group.rejected.map((entry) => entry.reason)], [[["kalyanchik", false, null, 29000]], ["out"]]);

    const doubled = await twoCards({});
    await link(doubled, await createCard(storm, { name: "Swipe Mango 50", brand: "Swipe", costPrice: 310, evidence: { stormSku: "SW-50" } }));
    const severalCards = await planOf(doubled);
    assert.deepEqual(
      [marksOf(severalCards), severalCards.group.rejected.map((entry) => entry.reason)],
      [[["kalyanchik", false, null, 29000]], ["several-cards", "several-cards"]],
      "cards that are shown and never chosen name no brand for the product"
    );

    const stocked = await ownProduct();
    await link(stocked, await createCard(kalyanchik, { name: "Swipe Mango 50 г", brand: null, costPrice: 290 }));
    await link(stocked, await createCard(storm, { name: "Mango 50", brand: null, costPrice: 300, evidence: { stormSku: "MG-51" } }));
    await setPrices(stocked, { published: 600, drafts: { uk: 600, ru: 600 } });
    const own = groupOf(await resolveProducts([stocked]), stocked);
    assert.deepEqual(
      [own.offers, own.referenceOffers].map((offers) => offers.map((offer) => [offer.source, offer.keepCost, offer.purchasePriceKop])),
      [
        [["own", false, 60000]],
        [
          ["kalyanchik", true, 60000],
          ["storm", true, 60000],
        ],
      ]
    );

    const together = await resolveProducts([await twoCards({ first: { brand: "Swipe" } }), await twoCards({})]);
    assert.deepEqual(together.groups.map((entry) => entry.offers.map((offer) => offer.keepCost)), [
      [true, true],
      [false, false],
    ]);
  });
});

const dealerBase = HOSTS["kalyanchik-opt"];
const colourSelector =
  '<div class="one-card__color"><span>Вид</span><ul><li><a href="javascript:void(0);" title="Синий"><input type="radio" name="option[1]" value="7"/></a></li></ul></div>';
const dealerSection = ([url], cost, sku) => `
  <a href="/logout/">Logout</a>
  <main class="catalog-block__right"><div id="catalog-list">
    <div class="productions-slider__card">
      <a href="${url}"><span class="prod-name">Шланг Hornet</span></a>
      <div class="opt-cat"><span class="prod-price__opt">РРЦ: 999 грн
        <span class="opt-price--close">Ваша цена: ${cost} грн</span>
        <div class="options-category"><table><tr><th>Цвет</th><th>Артикул</th></tr><tr><td>Синий</td><td>${sku}</td></tr></table></div>
        <a class="btn-buy">Купить</a>
      </span></div>
    </div>
  </div></main>`;

// The clock of a run whose crawl starts `skew` ms after it, before it when negative: the crawl starts at the
// reading numbered `start`.
const skewedClock = (time, tick, skew) => (start) => {
  let readings = 0;
  return () => {
    readings += 1;
    if (skew !== null && readings === start) time.clock += skew - 1000;
    return tick();
  };
};

// One dealer supplier with two sections of one card each, crawled by the real supplier watch on local pages.
const liveDealer = async (name, { selector = colourSelector } = {}) => {
  const sections = [`${dealerBase}component/${name}-a/`, `${dealerBase}component/${name}-b/`];
  const cards = [
    [`${dealerBase}10253_shlang_hornet_silikon/`, 220],
    [`${dealerBase}10254_shlang_hornet_soft_touch/`, 350],
  ];
  const productPage = (url, retail) => {
    const id = new URL(url).pathname.slice(1).split("_")[0];
    return fixture("product-no-options.html")
      .replace(`href="${dealerBase}10238_kalyan_hornet_eco_01/" rel="canonical"`, `href="${url}" rel="canonical"`)
      .replace('name="product_id" value="10238"', `name="product_id" value="${id}"`)
      .replace("<span>1500 грн </span>", `<span>${retail} грн </span>`)
      .replace('<input type="hidden" name="product_id"', `${selector}<input type="hidden" name="product_id"`);
  };
  const guestListing = ([url, price]) => `
    <main class="catalog-block__right"><div id="catalog-list">
      <div class="productions-slider__card">
        <a href="${url}"><span class="prod-name">Шланг Hornet</span></a>
        <span class="prod-price__opt">${price} грн</span>
        <a class="btn-buy">Купить</a>
      </div>
    </div></main>`;

  const supplier = await strapi.documents(SUPPLIER_UID).create({
    data: { name: `Kalyanchik ${name}`, baseUrl: dealerBase, adapter: "kalyanchik-opt", enabled: true, mode: "apply", priority: 10 },
  });
  const watches = [];
  for (const [index, listingUrl] of sections.entries()) {
    watches.push(await strapi.documents(SUPPLIER_WATCH_UID).create({ data: { supplier: supplier.documentId, title: `Section ${index}`, listingUrl } }));
  }
  const guest = new Map(sections.map((url, index) => [url, guestListing(cards[index])]));
  const dealer = new Map();
  const time = { clock: Date.parse("2026-12-20T03:00:00.000Z") };
  const tick = () => {
    time.clock += 1000;
    return new Date(time.clock);
  };
  // `within` runs the crawl in a run that really holds the supplier and decides how that run ends; `atFirstFetch` reads mid-run.
  // `startAt` is the time the run starts at instead of a day after the previous one; `skew` is that of `skewedClock`.
  const run = ({ watchDocumentIds = null, loginFailed = false, within = null, atFirstFetch = null, startAt = null, skew = null } = {}) => {
    time.clock = startAt === null ? time.clock + DAY : Date.parse(startAt) - 1000;
    const crawlClock = skewedClock(time, tick, skew);
    let pending = atFirstFetch;
    const fetchText = async (url) => {
      const observe = pending;
      pending = null;
      await observe?.();
      return guest.has(url) ? { url, text: guest.get(url) } : { url, text: productPage(...cards.find(([cardUrl]) => cardUrl === url)) };
    };
    const sessionFetchText = async (url, options) => {
      if (options?.form && !loginFailed) return { url, text: "Account" };
      if (options?.form || url === `${dealerBase}login/`) return { url, text: fixture("kalyanchik-dealer-login.html") };
      return { url, text: dealer.get(url) };
    };
    const env = { KALYANCHIK_DEALER_LOGIN: "test-user", KALYANCHIK_DEALER_PASSWORD: "test-password" };
    if (within) {
      const startedAt = tick();
      const crawlHeld = (ownership) => () =>
        crawlSupplier({ strapi, supplier: supplier.documentId, watchDocumentIds, now: crawlClock(1), ownership, supplierRunAt: startedAt, fetchText, sessionFetchText, env });
      return withSupplierLock({ strapi, supplier, startedAt }, (ownership) => within(crawlHeld(ownership), startedAt));
    }
    return runSupplier({
      strapi,
      supplier: supplier.documentId,
      now: crawlClock(2),
      watchDocumentIds,
      deps: { fetchText, sessionFetchText, env, refresh: async () => ({ ok: true }) },
    });
  };
  const itemOf = (externalId) =>
    strapi.db.query(SUPPLIER_ITEM_UID).findOne({ where: { supplier: { documentId: supplier.documentId }, externalId } });
  const supplierRow = () => strapi.db.query(SUPPLIER_UID).findOne({ where: { id: supplier.id } });
  const setSupplier = (data) => strapi.db.query(SUPPLIER_UID).update({ where: { id: supplier.id }, data });
  // A run whose lease ended: a restart marks it failed after its card writes, then its own process ends the crawl.
  const interrupted = (options, beforeRestart = async () => {}) => run({
    ...options,
    within: async (crawl) => {
      const result = await crawl();
      await beforeRestart();
      await setSupplier({ runLeaseUntil: new Date(Date.now() - 1000) });
      assert.ok((await resetInterruptedRuns(strapi)) >= 1);
      return result;
    },
  });

  // Links one product to each card and reads what the purchase would get for it right now.
  const order = async (option = "Синий") => {
    const products = [await createProduct(), await createProduct()];
    const items = [await itemOf("10253"), await itemOf("10254")];
    for (const [index, product] of products.entries()) await link(product, items[index], option);
    const saved = await insertOrder(products.map((product) => lineOf(product)));
    const read = async () => {
      const result = await resolve(saved, new Date(time.clock + 1000));
      return products.map((product) => {
        const entry = manualOf(result, product);
        if (entry) return [entry.reason, entry.candidates.map((c) => [c.reason, c.detail])];
        const offer = offerOf(result, product);
        return [offer.currentCostKop, offer.previousCostKop, offer.priceScope, offer.colorSku, offer.skuStatus];
      });
    };
    // The first variant of the draft of that order: its lists, its sums and what each dealer gets.
    read.draft = async () => (await prepareSupplierOrder(strapi, { orderId: saved.id }, new Date(time.clock + 1000))).orders[0].primary;
    return read;
  };

  return { supplier, watches, sections, cards, guest, dealer, run, interrupted, itemOf, supplierRow, setSupplier, order };
};

test("procurement offers follow real dealer checks", { skip: SKIP_REASON }, async () => {
  const { supplier, watches, sections, cards, dealer, run, order } = await liveDealer("procurement-section");

  dealer.set(sections[0], dealerSection(cards[0], 130, "817"));
  dealer.set(sections[1], dealerSection(cards[1], 171, "B-01"));
  const fullRun = await run();
  assert.equal(fullRun.status, "ok", JSON.stringify(fullRun.reason));
  const read = await order();

  assert.deepEqual(await read(), [
    [13000, null, "card", "817", "verified"],
    [17100, null, "card", "B-01", "verified"],
  ]);

  dealer.set(sections[0], dealerSection(cards[0], 120, "00817-B"));
  dealer.set(sections[1], dealerSection(cards[1], 160, "B-02"));
  const first = await run({ watchDocumentIds: [watches[0].documentId] });
  assert.deepEqual([first.status, first.crawl.partialRun], ["ok", true], JSON.stringify(first.reason));
  assert.deepEqual(
    await read(),
    [
      [12000, null, "card", "00817-B", "verified"],
      [17100, null, "card", "B-01", "verified"],
    ],
    "a targeted check renews only its own card"
  );

  const second = await run({ watchDocumentIds: [watches[1].documentId] });
  assert.deepEqual([second.status, second.crawl.partialRun], ["ok", true], JSON.stringify(second.reason));
  const afterSecond = await strapi.db.query(SUPPLIER_UID).findOne({ where: { id: supplier.id } });
  assert.equal(new Date(afterSecond.lastFullRunAt).toISOString(), fullRun.startedAt);
  assert.equal(new Date(afterSecond.lastRunAt).toISOString(), second.startedAt);
  assert.deepEqual(
    await read(),
    [
      [12000, null, "card", "00817-B", "verified"],
      [16000, null, "card", "B-02", "verified"],
    ],
    "a later check of another section keeps the earlier successful one"
  );

  const failedLogin = await run({ watchDocumentIds: [watches[0].documentId], loginFailed: true });
  assert.deepEqual(failedLogin.crawl.warnings.map((warning) => warning.code), ["dealer-login-failed"]);
  assert.deepEqual(
    await read(),
    [
      [null, 12000, "unknown", null, "review"],
      [16000, null, "card", "B-02", "verified"],
    ],
    "a check without the dealer read leaves only the earlier price"
  );

  let whileRunning = null;
  const unfinished = await run({
    watchDocumentIds: [watches[0].documentId],
    within: async (crawl) => {
      const result = await crawl();
      assert.equal((await strapi.db.query(SUPPLIER_UID).findOne({ where: { id: supplier.id } })).lastRunStatus, "running");
      whileRunning = await read();
      return result;
    },
  });
  assert.equal(unfinished.value.status, "ok", JSON.stringify(unfinished.value.reason));
  assert.deepEqual(whileRunning[0], ["no-eligible-source", [["unknown", "run-unfinished"]]], "an unfinished run confirms nothing");
});

test("procurement offers never take a check from a run that did not finish", { skip: SKIP_REASON }, async (t) => {
  const { supplier, watches, sections, cards, guest, dealer, run, interrupted, itemOf, supplierRow, order } = await liveDealer("procurement-lifecycle");
  const [sectionA, sectionB] = watches.map((watch) => [watch.documentId]);
  const failedA = ["no-eligible-source", [["unknown", "run-failed"]]];
  const unfinishedA = ["no-eligible-source", [["unknown", "run-unfinished"]]];
  const prices = (a, b) => {
    dealer.set(sections[0], dealerSection(cards[0], a[0], a[1]));
    dealer.set(sections[1], dealerSection(cards[1], b[0], b[1]));
  };

  prices([130, "817"], [171, "B-01"]);
  const fullRun = await run();
  assert.equal(fullRun.status, "ok", JSON.stringify(fullRun.reason));
  const read = await order();
  assert.deepEqual(await read(), [
    [13000, null, "card", "817", "verified"],
    [17100, null, "card", "B-01", "verified"],
  ]);
  let goodB = [17100, null, "card", "B-01", "verified"];

  await t.test("a run that fails after its card writes stays unusable while and after another section is checked", async () => {
    prices([120, "00817-B"], [160, "B-02"]);
    await assert.rejects(
      run({
        watchDocumentIds: sectionA,
        within: async (crawl) => {
          assert.equal((await crawl()).status, "ok");
          throw new Error("failed after the card write");
        },
      }),
      /failed after the card write/
    );
    const written = await itemOf("10253");
    assert.deepEqual([written.costPrice, written.dealerEvidence.checkedCostKop, written.dealerEvidence.colors[0].colorSku], [120, 12000, "00817-B"]);
    assert.equal((await supplierRow()).lastRunStatus, "failed");
    assert.deepEqual(await read(), [failedA, goodB]);

    let whileNextRuns = null;
    const next = await run({
      watchDocumentIds: sectionB,
      atFirstFetch: async () => {
        assert.equal((await supplierRow()).lastRunStatus, "running");
        whileNextRuns = await read();
      },
    });
    assert.equal(next.status, "ok", JSON.stringify(next.reason));
    assert.deepEqual(whileNextRuns, [failedA, goodB], "the start of another run revives nothing");
    goodB = [16000, null, "card", "B-02", "verified"];
    assert.deepEqual(await read(), [failedA, goodB], "a successful check of another section revives nothing");
  });

  await t.test("a failed run without a dealer price is not taken for a skipped check", async () => {
    await assert.rejects(
      run({
        watchDocumentIds: sectionA,
        loginFailed: true,
        within: async (crawl) => {
          await crawl();
          throw new Error("failed after the card write");
        },
      }),
      /failed after the card write/
    );
    assert.equal((await itemOf("10253")).dealerEvidence.priceCheckedAt, null);
    const next = await run({ watchDocumentIds: sectionB });
    assert.equal(next.status, "ok", JSON.stringify(next.reason));
    assert.deepEqual(await read(), [failedA, goodB]);
  });

  await t.test("a blocked run confirms nothing", async () => {
    const outcome = await run({ watchDocumentIds: sectionA, within: async (crawl) => ({ ...(await crawl()), status: "blocked" }) });
    assert.deepEqual([outcome.locked, outcome.value.status], [true, "blocked"]);
    assert.equal((await supplierRow()).lastRunStatus, "blocked");
    assert.deepEqual(await read(), [failedA, goodB]);
    const next = await run({ watchDocumentIds: sectionB });
    assert.equal(next.status, "ok", JSON.stringify(next.reason));
    assert.deepEqual(await read(), [failedA, goodB]);
  });

  await t.test("a run that lost its lock to a takeover confirms nothing, and neither does the run that took it", async () => {
    let endTaker = null;
    const outcome = await run({
      watchDocumentIds: sectionA,
      within: async (crawl, startedAt) => {
        const result = await crawl();
        endTaker = await takeOver(strapi, supplier, { startedAt });
        return result;
      },
    });
    assert.equal(outcome.value.status, "ok");
    assert.equal((await supplierRow()).lastRunStatus, "running");
    assert.deepEqual(await read(), [unfinishedA, goodB], "the taker that started at the very same time is not the run that read the card");
    await endTaker();
    assert.equal((await supplierRow()).lastRunStatus, "ok");
    assert.deepEqual(await read(), [failedA, goodB], "the taker's good end confirms only its own reads");
  });

  await t.test("a run interrupted by a restart confirms nothing", async () => {
    const outcome = await interrupted({ watchDocumentIds: sectionA }, async () => {
      assert.deepEqual(await read(), [unfinishedA, goodB]);
    });
    assert.equal(outcome.value.status, "ok");
    assert.equal((await supplierRow()).lastRunStatus, "failed", "the run that ended after the restart does not overwrite it");
    assert.deepEqual(await read(), [failedA, goodB]);
  });

  await t.test("a later successful check of the same card is used again", async () => {
    prices([110, "00817-C"], [160, "B-02"]);
    const again = await run({ watchDocumentIds: sectionA });
    assert.deepEqual([again.status, again.crawl.partialRun], ["ok", true], JSON.stringify(again.reason));
    assert.deepEqual(await read(), [[11000, null, "card", "00817-C", "verified"], goodB]);
  });

  await t.test("a partial full run keeps the cards of its good section", async () => {
    const listing = guest.get(sections[1]);
    guest.set(sections[1], "not a listing");
    prices([105, "00817-D"], [160, "B-02"]);
    const partial = await run();
    guest.set(sections[1], listing);
    assert.equal(partial.status, "partial", JSON.stringify(partial.reason));
    const [a, b] = await read();
    assert.deepEqual(a, [10500, null, "card", "00817-D", "verified"]);
    assert.deepEqual(b, ["no-eligible-source", [["unknown", "not-seen-this-run"]]]);
  });
});

test("procurement offers know the card a visit stamped when its crawl starts before the run by the clock", { skip: SKIP_REASON }, async (t) => {
  const failed = ["no-eligible-source", [["unknown", "run-failed"]]];
  const unfinished = ["no-eligible-source", [["unknown", "run-unfinished"]]];
  // How far the stamps of a card are from the run its check names, and how that run ended.
  const stampsOf = (item) => {
    const runAt = Date.parse(item.dealerEvidence.runAt);
    return [Date.parse(item.lastSeenAt) - runAt, Date.parse(item.lastPageAt) - runAt, item.dealerEvidence.runStatus ?? null];
  };
  const failAfterWrite = (seen) => async (crawl) => {
    assert.equal((await crawl()).status, "ok");
    await seen();
    throw new Error("failed after the card write");
  };

  // The last one puts every reading of the crawl, the dealer read too, before the start of its run.
  for (const [index, skew] of [1, 0, -1, -60000].entries()) {
    await t.test(`a dealer card of a crawl that starts ${skew} ms after its run`, async () => {
      const { watches, sections, cards, dealer, run, interrupted, itemOf, order } = await liveDealer(`procurement-skew-${index}`);
      const [sectionA, sectionB] = watches.map((watch) => [watch.documentId]);
      const prices = (a, b) => {
        dealer.set(sections[0], dealerSection(cards[0], a[0], a[1]));
        dealer.set(sections[1], dealerSection(cards[1], b[0], b[1]));
      };
      const stamps = async () => stampsOf(await itemOf("10253"));
      prices([130, "817"], [171, "B-01"]);
      const fullRun = await run();
      assert.equal(fullRun.status, "ok", JSON.stringify(fullRun.reason));
      const read = await order();
      let goodB = [17100, null, "card", "B-01", "verified"];
      assert.deepEqual(await read(), [[13000, null, "card", "817", "verified"], goodB]);

      prices([120, "00817-B"], [171, "B-01"]);
      let during = null;
      const whileHeld = async () => {
        during = await read();
      };
      await assert.rejects(run({ watchDocumentIds: sectionA, skew, within: failAfterWrite(whileHeld) }), /failed after the card write/);
      assert.deepEqual(await stamps(), [skew, skew, null]);
      assert.deepEqual(during, [unfinished, goodB], "the write of a run that has not ended is no check");
      assert.deepEqual(await read(), [failed, goodB]);

      prices([120, "00817-B"], [160, "B-02"]);
      const other = await run({ watchDocumentIds: sectionB, skew });
      assert.equal(other.status, "ok", JSON.stringify(other.reason));
      goodB = [16000, null, "card", "B-02", "verified"];
      assert.deepEqual(await read(), [failed, goodB], "a successful check of another section revives nothing and is used itself");

      const blocked = await run({ watchDocumentIds: sectionA, skew, within: async (crawl) => ({ ...(await crawl()), status: "blocked" }) });
      assert.deepEqual([blocked.locked, blocked.value.status], [true, "blocked"]);
      assert.deepEqual(await stamps(), [skew, skew, null]);
      assert.deepEqual(await read(), [failed, goodB]);
      assert.equal((await run({ watchDocumentIds: sectionB, skew })).status, "ok");
      assert.deepEqual(await read(), [failed, goodB]);

      const restarted = await interrupted({ watchDocumentIds: sectionA, skew }, async () => {
        assert.deepEqual(await read(), [unfinished, goodB]);
      });
      assert.equal(restarted.value.status, "ok");
      assert.deepEqual(await stamps(), [skew, skew, null]);
      assert.deepEqual(await read(), [failed, goodB]);

      prices([110, "00817-C"], [160, "B-02"]);
      const again = await run({ watchDocumentIds: sectionA, skew });
      assert.deepEqual([again.status, again.crawl.partialRun], ["ok", true], JSON.stringify(again.reason));
      assert.deepEqual(await stamps(), [skew, skew, "ok"]);
      const { dealerEvidence: check } = await itemOf("10253");
      assert.equal(Date.parse(check.priceCheckedAt) < Date.parse(check.runAt), skew < -1000, "the dealer read is dated by the clock of the crawl");
      assert.deepEqual(await read(), [[11000, null, "card", "00817-C", "verified"], goodB], "a check its run confirmed is used again");
    });

    await t.test(`a Storm card of a crawl that starts ${skew} ms after its run`, async () => {
      const { run, stored, read } = await liveStorm(`procurement-skew-${index}`);
      const good = [483000, null, "ST-07"];
      const stamps = async () => stampsOf(await stored());
      assert.deepEqual(await read(), good);

      let during = null;
      const whileHeld = async () => {
        during = await read();
      };
      await assert.rejects(run({ targeted: true, skew, within: failAfterWrite(whileHeld) }), /failed after the card write/);
      assert.deepEqual(await stamps(), [skew, skew, null]);
      assert.deepEqual(during, unfinished, "the write of a run that has not ended is no check");
      assert.deepEqual(await read(), failed);

      const blocked = await run({ targeted: true, skew, within: async (crawl) => ({ ...(await crawl()), status: "blocked" }) });
      assert.deepEqual([blocked.locked, blocked.value.status], [true, "blocked"]);
      assert.deepEqual(await stamps(), [skew, skew, null]);
      assert.deepEqual(await read(), failed);

      const again = await run({ targeted: true, skew });
      assert.equal(again.status, "ok", JSON.stringify(again.reason));
      assert.deepEqual(await stamps(), [skew, skew, "ok"]);
      assert.deepEqual(await read(), good, "a targeted check its run confirmed keeps the price and the code it read");
    });
  }

  await t.test("a full run whose crawl started before it by the clock still has to see its cards", async () => {
    const { sections, cards, dealer, run, itemOf, order } = await liveDealer("procurement-skew-full");
    dealer.set(sections[0], dealerSection(cards[0], 130, "817"));
    dealer.set(sections[1], dealerSection(cards[1], 171, "B-01"));
    assert.equal((await run()).status, "ok");
    const read = await order();
    const unseen = ["no-eligible-source", [["unknown", "not-seen-this-run"]]];
    assert.equal((await run({ skew: -1 })).status, "ok");
    assert.deepEqual(stampsOf(await itemOf("10253")), [-1, -1, "ok"]);
    assert.deepEqual(await read(), [unseen, unseen], "the stamp of a visit stands in for no check of the full run");
    assert.equal((await run()).status, "ok");
    assert.deepEqual(await read(), [[13000, null, "card", "817", "verified"], [17100, null, "card", "B-01", "verified"]]);
  });
});

test("procurement offers take no card that the latest usable full run did not check", { skip: SKIP_REASON }, async (t) => {
  const { watches, sections, cards, guest, dealer, run, itemOf, supplierRow, setSupplier, order } = await liveDealer("procurement-membership");
  const [sectionA, sectionB] = watches.map((watch) => [watch.documentId]);
  const unseenA = ["no-eligible-source", [["unknown", "not-seen-this-run"]]];
  const prices = (a, b) => {
    dealer.set(sections[0], dealerSection(cards[0], a[0], a[1]));
    dealer.set(sections[1], dealerSection(cards[1], b[0], b[1]));
  };
  const listingA = guest.get(sections[0]);
  const fullRunWithoutA = async (startAt) => {
    guest.set(sections[0], "not a listing");
    try {
      const partial = await run({ startAt });
      assert.deepEqual([partial.status, partial.startedAt, partial.crawl.partialRun], ["partial", startAt, false], JSON.stringify(partial.reason));
      assert.equal(new Date((await supplierRow()).lastFullRunAt).toISOString(), startAt);
      return partial;
    } finally {
      guest.set(sections[0], listingA);
    }
  };
  const hourFrom = (time, hours) => new Date(Date.parse(time) + hours * 60 * 60 * 1000).toISOString();

  prices([130, "817"], [171, "B-01"]);
  const first = await run();
  assert.equal(first.status, "ok", JSON.stringify(first.reason));
  const read = await order();
  let goodA = [13000, null, "card", "817", "verified"];
  assert.deepEqual(await read(), [goodA, [17100, null, "card", "B-01", "verified"]]);

  await t.test("a check of another section at the very same time keeps the card of the full run", async () => {
    prices([130, "817"], [165, "B-02"]);
    const targeted = await run({ watchDocumentIds: sectionB, startAt: first.startedAt });
    assert.deepEqual([targeted.status, targeted.startedAt, targeted.crawl.partialRun], ["ok", first.startedAt, true], JSON.stringify(targeted.reason));
    assert.deepEqual(await read(), [goodA, [16500, null, "card", "B-02", "verified"]]);
  });

  await t.test("a partial full run at the very same time drops the card it did not see and keeps what is stored for it", async () => {
    const before = await itemOf("10253");
    prices([130, "817"], [160, "B-03"]);
    await fullRunWithoutA(first.startedAt);
    assert.deepEqual(await read(), [unseenA, [16000, null, "card", "B-03", "verified"]]);

    const { dealerEvidence: check, ...stored } = await itemOf("10253");
    const { dealerEvidence: checkBefore, ...storedBefore } = before;
    assert.deepEqual(stored, storedBefore, "price, cost, stock, state and the times of the card are untouched");
    assert.deepEqual([check.runStatus, check.checkedCostKop, check.colors[0].colorSku, Object.hasOwn(check, "runOwner")], ["ok", 13000, "817", false]);
    assert.deepEqual([checkBefore.runStatus, checkBefore.runAt], [check.runStatus, check.runAt]);
  });

  await t.test("a later check of another section at that time does not bring the card back", async () => {
    prices([130, "817"], [150, "B-04"]);
    const targeted = await run({ watchDocumentIds: sectionB, startAt: first.startedAt });
    assert.deepEqual([targeted.status, targeted.startedAt], ["ok", first.startedAt], JSON.stringify(targeted.reason));
    assert.deepEqual(await read(), [unseenA, [15000, null, "card", "B-04", "verified"]]);
  });

  let checkedA = null;
  await t.test("the card is used again once a run checks it", async () => {
    prices([125, "818"], [150, "B-04"]);
    checkedA = await run({ watchDocumentIds: sectionA });
    assert.equal(checkedA.status, "ok", JSON.stringify(checkedA.reason));
    goodA = [12500, null, "card", "818", "verified"];
    assert.deepEqual(await read(), [goodA, [15000, null, "card", "B-04", "verified"]]);
  });

  await t.test("a partial full run whose clock went back drops the card it did not see", async () => {
    prices([125, "818"], [140, "B-05"]);
    await fullRunWithoutA(hourFrom(first.startedAt, -1));
    assert.deepEqual(await read(), [unseenA, [14000, null, "card", "B-05", "verified"]]);

    const later = await run({ watchDocumentIds: sectionB, startAt: hourFrom(checkedA.startedAt, 1) });
    assert.equal(later.status, "ok", JSON.stringify(later.reason));
    assert.deepEqual(await read(), [unseenA, [14000, null, "card", "B-05", "verified"]], "a later check of another section leaves it out");
  });

  await t.test("a card that never had a check is dropped by the full run that did not see it", async () => {
    prices([130, "817"], [171, "B-01"]);
    const full = await run({ startAt: hourFrom(checkedA.startedAt, 48) });
    assert.equal(full.status, "ok", JSON.stringify(full.reason));
    const goodB = [17100, null, "card", "B-01", "verified"];
    assert.deepEqual(await read(), [[13000, null, "card", "817", "verified"], goodB]);
    const { id } = await itemOf("10253");
    await strapi.db.query(SUPPLIER_ITEM_UID).update({ where: { id }, data: { dealerEvidence: null } });
    assert.deepEqual(await read(), [unseenA, goodB], "no full run of this supplier checked the card");
    await setSupplier({ dealerFullRunId: null });
    assert.deepEqual(
      await read(),
      [[null, 13000, "unknown", null, "review"], goodB],
      "before the first full run that names its checks, a card seen before the checks were kept shows its stored cost"
    );

    await fullRunWithoutA(full.startedAt);
    assert.deepEqual(await read(), [unseenA, goodB]);
  });

  await t.test("a gone card that never had a check stays out for its own reason after a full run that did not see it", async () => {
    const { id } = await itemOf("10253");
    const gone = { state: "gone", stateBeforeGone: "linked", dealerEvidence: null };
    await strapi.db.query(SUPPLIER_ITEM_UID).update({ where: { id }, data: gone });
    const goneA = ["no-eligible-source", [["out", "supplier-gone"]]];
    const goodB = [17100, null, "card", "B-01", "verified"];
    assert.deepEqual(await read(), [goneA, goodB]);

    const partial = await fullRunWithoutA(hourFrom(checkedA.startedAt, 72));
    const stored = await itemOf("10253");
    assert.deepEqual([stored.state, stored.stateBeforeGone, stored.dealerEvidence], ["gone", "linked", null], "the run writes nothing to the card");
    assert.deepEqual(await read(), [goneA, goodB]);
    assert.equal((await run({ watchDocumentIds: sectionB, startAt: partial.startedAt })).status, "ok");
    assert.deepEqual(await read(), [goneA, goodB]);
  });
});

// The database refuses the statement that confirms the checks of a run for one card, and the errors logged meanwhile are kept.
const refusingConfirmation = async (externalId, work) => {
  const knex = strapi.db.connection;
  const items = strapi.db.metadata.get(SUPPLIER_ITEM_UID);
  const column = items.attributes.dealerEvidence.columnName;
  await knex.raw(`create function refuse_confirmation() returns trigger language plpgsql as $$ begin
    if new."${column}"->>'runStatus' is not null and new."${column}"->>'externalId' = '${externalId}' then
      raise exception 'confirmation refused';
    end if;
    return new;
  end $$`);
  await knex.raw("create trigger refuse_confirmation before update on ?? for each row execute function refuse_confirmation()", [items.tableName]);
  const errors = [];
  const logError = strapi.log.error;
  strapi.log.error = (message) => errors.push(String(message));
  try {
    return { result: await work(), errors };
  } finally {
    strapi.log.error = logError;
    await knex.raw("drop trigger if exists refuse_confirmation on ??", [items.tableName]);
    await knex.raw("drop function if exists refuse_confirmation()");
  }
};

test("procurement offers take no card of a full run whose confirmation the database refused", { skip: SKIP_REASON }, async (t) => {
  const { watches, sections, cards, guest, dealer, run, itemOf, supplierRow, order } = await liveDealer("procurement-refused-confirmation");
  const [sectionA, sectionB] = watches.map((watch) => [watch.documentId]);
  const unseenA = ["no-eligible-source", [["unknown", "not-seen-this-run"]]];
  const failed = ["no-eligible-source", [["unknown", "run-failed"]]];
  const prices = (a, b) => {
    dealer.set(sections[0], dealerSection(cards[0], a[0], a[1]));
    dealer.set(sections[1], dealerSection(cards[1], b[0], b[1]));
  };
  const listingA = guest.get(sections[0]);
  const fullRunId = async () => (await supplierRow()).dealerFullRunId;
  const stampOf = async (externalId) => (await itemOf(externalId)).dealerEvidence.fullRunId;
  // A full run that does not see card A and whose confirming statement is refused for card B: its status and a new full-run ID are saved.
  const refusedFullRunWithoutA = async (startAt) => {
    const [cardBefore, stampBefore, idBefore] = [await itemOf("10253"), await stampOf("10254"), await fullRunId()];
    guest.set(sections[0], "not a listing");
    try {
      const { result, errors } = await refusingConfirmation("10254", () => run({ startAt }));
      assert.deepEqual([result.status, result.startedAt, result.crawl.partialRun], ["partial", startAt, false], JSON.stringify(result.reason));
      assert.equal(errors.filter((message) => /were not confirmed/.test(message)).length, 1, JSON.stringify(errors));
    } finally {
      guest.set(sections[0], listingA);
    }
    const saved = await supplierRow();
    assert.deepEqual(
      [saved.lastRunStatus, saved.lastFullRunStatus, new Date(saved.lastFullRunAt).toISOString(), new Date(saved.lastRunAt).toISOString()],
      ["partial", "partial", startAt, startAt],
      "the run status is saved as before"
    );
    assert.deepEqual(await itemOf("10253"), cardBefore, "nothing of the card the run did not see is rewritten");
    return async () => {
      assert.match(saved.dealerFullRunId, UUID);
      assert.notEqual(saved.dealerFullRunId, idBefore, "the status write names a new full run");
      assert.deepEqual([(await itemOf("10254")).dealerEvidence.runStatus, await stampOf("10254")], [null, stampBefore], "no check is named after it");
    };
  };
  const full = async (a, b, startAt = null) => {
    prices(a, b);
    const result = await run({ startAt });
    assert.equal(result.status, "ok", JSON.stringify(result.reason));
    assert.deepEqual(await read(), [[a[0] * 100, null, "card", a[1], "verified"], [b[0] * 100, null, "card", b[1], "verified"]]);
    const id = await fullRunId();
    assert.match(id, UUID);
    assert.deepEqual([await stampOf("10253"), await stampOf("10254")], [id, id], "a full run names the checks it confirms");
    return result;
  };
  const checkB = async (b, startAt = null) => {
    prices([130, "817"], b);
    const idBefore = await fullRunId();
    const targeted = await run({ watchDocumentIds: sectionB, startAt });
    assert.deepEqual([targeted.status, targeted.crawl.partialRun], ["ok", true], JSON.stringify(targeted.reason));
    assert.deepEqual(await read(), [unseenA, [b[0] * 100, null, "card", b[1], "verified"]]);
    assert.deepEqual([await fullRunId(), await stampOf("10254")], [idBefore, idBefore], "a check of one section takes the full run stored now and leaves it");
  };
  const hourFrom = (time, hours) => new Date(Date.parse(time) + hours * 60 * 60 * 1000).toISOString();

  prices([130, "817"], [171, "B-01"]);
  const first = await run();
  assert.equal(first.status, "ok", JSON.stringify(first.reason));
  const read = await order();
  assert.deepEqual(await read(), [[13000, null, "card", "817", "verified"], [17100, null, "card", "B-01", "verified"]]);

  await t.test("a refused full run at the very same time leaves neither the card it missed nor the one it could not confirm", async () => {
    prices([130, "817"], [160, "B-02"]);
    const renamed = await refusedFullRunWithoutA(first.startedAt);
    assert.deepEqual(await read(), [unseenA, failed]);
    await renamed();
  });

  await t.test("a later check of the other section at that time brings back that section only", async () => {
    await checkB([150, "B-03"], first.startedAt);
  });

  await t.test("a failed check of the missed card leaves it out, whatever follows in the other section", async () => {
    prices([125, "818"], [150, "B-03"]);
    await assert.rejects(
      run({
        watchDocumentIds: sectionA,
        startAt: first.startedAt,
        within: async (crawl) => {
          assert.equal((await crawl()).status, "ok");
          throw new Error("failed after the card write");
        },
      }),
      /failed after the card write/
    );
    assert.equal((await itemOf("10253")).dealerEvidence.checkedCostKop, 12500, "the failed run did write the card");
    assert.deepEqual(await read(), [failed, [15000, null, "card", "B-03", "verified"]]);
    prices([125, "818"], [145, "B-04"]);
    assert.equal((await run({ watchDocumentIds: sectionB, startAt: first.startedAt })).status, "ok");
    assert.deepEqual(await read(), [failed, [14500, null, "card", "B-04", "verified"]]);
  });

  let clean = null;
  await t.test("a complete full run brings both cards back", async () => {
    clean = await full([130, "817"], [171, "B-01"]);
  });

  await t.test("a refused full run a millisecond later, before the card was last seen, leaves it out", async () => {
    const startAt = new Date(Date.parse(clean.startedAt) + 1).toISOString();
    assert.ok(new Date((await itemOf("10253")).lastSeenAt).toISOString() > startAt);
    prices([130, "817"], [160, "B-02"]);
    const renamed = await refusedFullRunWithoutA(startAt);
    assert.deepEqual(await read(), [unseenA, failed]);
    await renamed();
    await checkB([150, "B-03"]);
  });

  await t.test("a refused full run whose clock went back leaves it out", async () => {
    clean = await full([130, "817"], [171, "B-01"]);
    prices([130, "817"], [160, "B-02"]);
    const renamed = await refusedFullRunWithoutA(hourFrom(clean.startedAt, -1));
    assert.deepEqual(await read(), [unseenA, failed]);
    await renamed();
    await checkB([140, "B-04"], hourFrom(clean.startedAt, 1));
  });

  await t.test("a check of the missed card by a run that ends well brings it back", async () => {
    prices([120, "819"], [140, "B-04"]);
    const targeted = await run({ watchDocumentIds: sectionA });
    assert.equal(targeted.status, "ok", JSON.stringify(targeted.reason));
    assert.deepEqual(await read(), [[12000, null, "card", "819", "verified"], [14000, null, "card", "B-04", "verified"]]);
    await full([130, "817"], [171, "B-01"]);
  });
});

test("procurement offers keep a dealer colour choice that came without a price", { skip: SKIP_REASON }, async () => {
  const { watches, sections, cards, dealer, run, itemOf, order } = await liveDealer("procurement-choice", { selector: "" });
  const dealerCard = ([url], price) => `
    <a href="/logout/">Logout</a>
    <main class="catalog-block__right"><div id="catalog-list">
      <div class="productions-slider__card">
        <a href="${url}"><span class="prod-name">Шланг Hornet</span></a>
        <div class="opt-cat"><span class="prod-price__opt">РРЦ: 999 грн
          ${price}
          <div class="options-category"><select name="option[1]"><option value="7">Blue</option><option value="8">Red</option></select></div>
          <a class="btn-buy">Купить</a>
        </span></div>
      </div>
    </div></main>`;
  dealer.set(sections[0], dealerCard(cards[0], '<span class="opt-price--close">Ваша цена: 120 грн</span>'));
  dealer.set(sections[1], dealerCard(cards[1], ""));
  const fullRun = await run();
  assert.equal(fullRun.status, "ok", JSON.stringify(fullRun.reason));
  const items = [await itemOf("10253"), await itemOf("10254")];
  assert.deepEqual(
    items.map((item) => [item.options, item.dealerEvidence.checkedCostKop, item.dealerEvidence.priceScope, item.dealerEvidence.choice, item.dealerEvidence.colors]),
    [
      [[], 12000, "card", true, []],
      [[], null, "unknown", true, []],
    ],
    "the dealer card offers a choice the guest page and the price do not show"
  );

  const read = await order(null);
  const required = ["no-eligible-source", [["variant-required", null]]];
  assert.deepEqual(await read(), [required, required]);

  const sectionA = [watches[0].documentId];
  const failedLogin = await run({ watchDocumentIds: sectionA, loginFailed: true });
  assert.deepEqual([failedLogin.status, failedLogin.crawl.warnings.map((warning) => warning.code)], ["ok", ["dealer-login-failed"]]);
  assert.deepEqual(
    [(await itemOf("10253")).dealerEvidence.runAt, await read()],
    [failedLogin.startedAt, [required, required]],
    "a visit without the dealer view does not lift a choice the dealer card showed"
  );

  dealer.set(sections[0], dealerCard([`${dealerBase}19999_inshyi_shlang/`], '<span class="opt-price--close">Ваша цена: 90 грн</span>'));
  const leftOut = await run({ watchDocumentIds: sectionA });
  const unlisted = await itemOf("10253");
  assert.equal(leftOut.status, "ok", JSON.stringify(leftOut.reason));
  assert.deepEqual([unlisted.dealerEvidence.runAt, unlisted.dealerEvidence.choice, unlisted.dealerEvidence.runStatus], [leftOut.startedAt, true, "ok"]);
  assert.deepEqual((await read())[0], required, "nor does a dealer listing that left the card out");

  await assert.rejects(
    run({
      watchDocumentIds: sectionA,
      loginFailed: true,
      within: async (crawl) => {
        await crawl();
        throw new Error("failed after the card write");
      },
    }),
    /failed after the card write/
  );
  const again = await run({ watchDocumentIds: sectionA, loginFailed: true });
  assert.equal(again.status, "ok", JSON.stringify(again.reason));
  assert.deepEqual((await read())[0], required, "the choice outlives a failed run between two unread visits");

  dealer.set(sections[0], `
    <a href="/logout/">Logout</a>
    <main class="catalog-block__right"><div id="catalog-list">
      <div class="productions-slider__card">
        <a href="${cards[0][0]}"><span class="prod-name">Шланг Hornet</span></a>
        <span class="prod-price__opt">РРЦ: 999 грн <span class="opt-price--close">Ваша цена: 120 грн</span></span>
        <a class="btn-buy">Купить</a>
      </div>
    </div></main>`);
  const lifted = await run({ watchDocumentIds: sectionA });
  assert.equal(lifted.status, "ok", JSON.stringify(lifted.reason));
  assert.deepEqual(
    [(await itemOf("10253")).dealerEvidence.choice, (await read())[0]],
    [false, [12000, null, "variant", null, null]],
    "the dealer card read without a choice lifts it"
  );
});

test("procurement offers lift a dealer colour choice only after a confirmed dealer read without one", { skip: SKIP_REASON }, async () => {
  const { watches, sections, cards, dealer, run, interrupted, itemOf, order } = await liveDealer("procurement-choice-lift", { selector: "" });
  const sectionA = [watches[0].documentId];
  const card = ([url], inner) => `
    <a href="/logout/">Logout</a>
    <main class="catalog-block__right"><div id="catalog-list">
      <div class="productions-slider__card">
        <a href="${url}"><span class="prod-name">Шланг Hornet</span></a>
        ${inner}
      </div>
    </div></main>`;
  const price = 'РРЦ: 999 грн <span class="opt-price--close">Ваша цена: 120 грн</span>';
  const withChoice = (listed) => card(listed, `<div class="opt-cat"><span class="prod-price__opt">${price}
    <div class="options-category"><select name="option[1]"><option value="7">Blue</option><option value="8">Red</option></select></div>
    <a class="btn-buy">Купить</a></span></div>`);
  const withoutChoice = card(cards[0], `<span class="prod-price__opt">${price}</span><a class="btn-buy">Купить</a>`);
  const required = ["no-eligible-source", [["variant-required", null]]];
  const failedRun = ["no-eligible-source", [["unknown", "run-failed"]]];
  const choiceOf = async () => (await itemOf("10253")).dealerEvidence.choice;
  const failAfterWrites = async (crawl) => {
    assert.equal((await crawl()).status, "ok");
    throw new Error("failed after the card write");
  };
  const guestOnly = async () => {
    const result = await run({ watchDocumentIds: sectionA, loginFailed: true });
    assert.deepEqual([result.status, result.crawl.warnings.map((warning) => warning.code)], ["ok", ["dealer-login-failed"]]);
  };

  dealer.set(sections[0], withChoice(cards[0]));
  dealer.set(sections[1], withChoice(cards[1]));
  const fullRun = await run();
  assert.equal(fullRun.status, "ok", JSON.stringify(fullRun.reason));
  const read = await order(null);
  assert.deepEqual([(await itemOf("10253")).options, await choiceOf(), await read()], [[], true, [required, required]]);

  dealer.set(sections[0], withoutChoice);
  await assert.rejects(run({ watchDocumentIds: sectionA, within: failAfterWrites }), /failed after the card write/);
  assert.deepEqual([await choiceOf(), await read()], [false, [failedRun, required]], "a failed run read the dealer card without the choice");
  await guestOnly();
  assert.deepEqual(await read(), [required, required], "a read of a run that failed does not lift the choice for the next visit");

  await assert.rejects(run({ watchDocumentIds: sectionA, within: failAfterWrites }), /failed after the card write/);
  assert.equal((await interrupted({ watchDocumentIds: sectionA })).value.status, "ok");
  const blocked = await run({ watchDocumentIds: sectionA, within: async (crawl) => ({ ...(await crawl()), status: "blocked" }) });
  assert.equal(blocked.value.status, "blocked");
  assert.deepEqual([await choiceOf(), await read()], [false, [failedRun, required]], "failed, interrupted and blocked reads in a row");
  await guestOnly();
  assert.deepEqual(await read(), [required, required], "no number of unconfirmed reads lifts it");
  await guestOnly();
  assert.deepEqual(await read(), [required, required]);

  const lifted = await run({ watchDocumentIds: sectionA });
  assert.equal(lifted.status, "ok", JSON.stringify(lifted.reason));
  assert.deepEqual(await read(), [[12000, null, "variant", null, null], required], "a run that ends usable and read the card without the choice lifts it");
  await guestOnly();
  assert.deepEqual(await read(), [[null, 12000, "unknown", null, null], required], "and it stays lifted when the next visit has no dealer view");
});

// A dealer listing of one card that offers no choice.
const plainDealerCard = ([url], cost) => `
  <a href="/logout/">Logout</a>
  <main class="catalog-block__right"><div id="catalog-list">
    <div class="productions-slider__card">
      <a href="${url}"><span class="prod-name">Шланг Hornet</span></a>
      <span class="prod-price__opt">РРЦ: 999 грн <span class="opt-price--close">Ваша цена: ${cost} грн</span></span>
      <a class="btn-buy">Купить</a>
    </div>
  </div></main>`;
const UNSEEN_BY_DEALER = ["no-eligible-source", [["dealer-card-unchecked", null]]];
const COLOUR_REQUIRED = ["no-eligible-source", [["variant-required", null]]];

test("procurement offers wait for a first dealer view of a card without a linked colour", { skip: SKIP_REASON }, async () => {
  const { watches, sections, cards, dealer, run, itemOf, order } = await liveDealer("procurement-first-view", { selector: "" });
  const guestOnly = async () => {
    const result = await run({ loginFailed: true });
    assert.deepEqual([result.status, result.crawl.warnings.map((warning) => warning.code)], ["ok", ["dealer-login-failed"]]);
  };
  const memory = async () =>
    (await Promise.all(["10253", "10254"].map(itemOf))).map(({ dealerEvidence: check }) => [check.choice, check.noChoiceBefore ?? null, check.runStatus]);

  dealer.set(sections[0], plainDealerCard(cards[0], 130));
  dealer.set(sections[1], dealerSection(cards[1], 171, "B-01"));
  await guestOnly();
  const read = await order(null);
  assert.deepEqual(await read(), [UNSEEN_BY_DEALER, UNSEEN_BY_DEALER], "the first full run could not sign in: no card was seen as a dealer");
  await guestOnly();
  assert.deepEqual([await read(), await memory()], [[UNSEEN_BY_DEALER, UNSEEN_BY_DEALER], [[null, null, "ok"], [null, null, "ok"]]], "nor by the second one");

  const fullRun = await run();
  assert.equal(fullRun.status, "ok", JSON.stringify(fullRun.reason));
  assert.deepEqual(
    await read(),
    [[13000, null, "variant", null, null], COLOUR_REQUIRED],
    "the dealer view shows one card without a choice and a choice on the other"
  );

  await guestOnly();
  assert.deepEqual(
    [await read(), await memory()],
    [[[null, 13000, "unknown", null, null], COLOUR_REQUIRED], [[null, true, "ok"], [true, null, "ok"]]],
    "a failed sign-in keeps both: the card without a choice stays usable, its price is not promoted"
  );
  await guestOnly();
  assert.deepEqual(await read(), [[null, 13000, "unknown", null, null], COLOUR_REQUIRED], "however many times it fails");

  dealer.set(sections[1], plainDealerCard(cards[1], 172));
  const cleared = await run({ watchDocumentIds: [watches[1].documentId] });
  assert.equal(cleared.status, "ok", JSON.stringify(cleared.reason));
  assert.deepEqual(
    await read(),
    [[null, 13000, "unknown", null, null], [17200, null, "variant", null, null]],
    "a confirmed dealer read without the choice clears it"
  );
  await guestOnly();
  assert.deepEqual(
    [await read(), await memory()],
    [[[null, 13000, "unknown", null, null], [null, 17200, "unknown", null, null]], [[null, true, "ok"], [null, true, "ok"]]]
  );
});

test("procurement offers take a first dealer view only from a run that ended usable", { skip: SKIP_REASON }, async () => {
  const { watches, sections, cards, dealer, run, interrupted, itemOf, order } = await liveDealer("procurement-first-view-lost", { selector: "" });
  const [sectionA, sectionB] = watches.map((watch) => [watch.documentId]);
  const failedRun = ["no-eligible-source", [["unknown", "run-failed"]]];
  const guestOnly = async () => {
    const result = await run({ loginFailed: true });
    assert.deepEqual([result.status, result.crawl.warnings.map((warning) => warning.code)], ["ok", ["dealer-login-failed"]]);
  };
  const failAfterWrites = async (crawl) => {
    assert.equal((await crawl()).status, "ok");
    throw new Error("failed after the card write");
  };
  const lostRead = async (section, externalId) => {
    await assert.rejects(run({ watchDocumentIds: section, within: failAfterWrites }), /failed after the card write/);
    const { dealerEvidence: check } = await itemOf(externalId);
    return [check.choice, check.runStatus];
  };

  dealer.set(sections[0], plainDealerCard(cards[0], 130));
  dealer.set(sections[1], dealerSection(cards[1], 171, "B-01"));
  await guestOnly();
  const read = await order(null);

  assert.deepEqual(await lostRead(sectionA, "10253"), [false, null], "a run that failed read the dealer card without a choice");
  assert.deepEqual(await read(), [failedRun, UNSEEN_BY_DEALER]);
  await guestOnly();
  assert.deepEqual(await read(), [UNSEEN_BY_DEALER, UNSEEN_BY_DEALER], "which is not the first dealer view of the card");

  assert.equal((await interrupted({ watchDocumentIds: sectionA })).value.status, "ok");
  const blocked = await run({ watchDocumentIds: sectionA, within: async (crawl) => ({ ...(await crawl()), status: "blocked" }) });
  assert.equal(blocked.value.status, "blocked");
  await guestOnly();
  assert.deepEqual(await read(), [UNSEEN_BY_DEALER, UNSEEN_BY_DEALER], "nor are an interrupted and a blocked read");

  const first = await run({ watchDocumentIds: sectionA });
  assert.equal(first.status, "ok", JSON.stringify(first.reason));
  assert.deepEqual(await read(), [[13000, null, "variant", null, null], UNSEEN_BY_DEALER], "a check of one section proves its own card only");
  await guestOnly();
  assert.deepEqual(await read(), [[null, 13000, "unknown", null, null], UNSEEN_BY_DEALER]);

  const fullRun = await run();
  assert.equal(fullRun.status, "ok", JSON.stringify(fullRun.reason));
  assert.deepEqual(await read(), [[13000, null, "variant", null, null], COLOUR_REQUIRED], "the dealer card of the other one shows a choice");

  dealer.set(sections[1], plainDealerCard(cards[1], 172));
  assert.deepEqual(await lostRead(sectionB, "10254"), [false, null], "a run that failed read it without the choice");
  await guestOnly();
  assert.deepEqual(await read(), [[null, 13000, "unknown", null, null], COLOUR_REQUIRED], "a lost read takes no known choice back");

  const cleared = await run({ watchDocumentIds: sectionB });
  assert.equal(cleared.status, "ok", JSON.stringify(cleared.reason));
  assert.deepEqual(await read(), [[null, 13000, "unknown", null, null], [17200, null, "variant", null, null]]);
  await guestOnly();
  assert.deepEqual(await read(), [[null, 13000, "unknown", null, null], [null, 17200, "unknown", null, null]], "both stay known to have no choice");
});

// What is left of a page when the response ends right after `mark`.
const cutAfter = (html, mark) => {
  assert.ok(html.includes(mark), mark);
  return html.slice(0, html.indexOf(mark) + mark.length);
};
const cardFrom = (page) => page.slice(page.indexOf('<div class="productions-slider__card">'));
const UNKNOWN_PRICE = [null, null, "unknown", null, null];

test("procurement offers take no first dealer view from a card that was not read whole", { skip: SKIP_REASON }, async (t) => {
  const setup = async (name) => {
    const dealerRun = await liveDealer(name, { selector: "" });
    const { run, itemOf } = dealerRun;
    const visit = async (warnings = [], options = {}) => {
      const result = await run(options);
      assert.deepEqual([result.status, result.crawl.warnings.map((warning) => warning.code)], ["ok", warnings]);
    };
    const guestOnly = () => visit(["dealer-login-failed"], { loginFailed: true });
    const memory = async (externalId) => {
      const { dealerEvidence: check } = await itemOf(externalId);
      return [check.choice, check.noChoiceBefore ?? null, check.checkedCostKop, check.runStatus];
    };
    return { ...dealerRun, visit, guestOnly, memory };
  };

  await t.test("a saved dealer page cut after the name of a card", async () => {
    const { sections, cards, dealer, visit, guestOnly, memory, order } = await setup("procurement-cut-name");
    const live = fixture("kalyanchik-dealer-listing-live.html").split("\n");
    const afterName = live.slice(0, 24).join("\n");
    const withColours = `${live.slice(0, 38).join("\n")}\n</div></main>`;
    const withoutPrice = plainDealerCard(cards[1], 171).replace(/<span class="opt-price--close">[^<]+<\/span>/, "");
    const incomplete = ["kalyanchik-dealer-listing-incomplete"];
    assert.match(afterName, /<span class="prod-name">Силиконовый шланг Hornet<\/span><\/div>$/);

    dealer.set(sections[0], plainDealerCard(cards[0], 130));
    dealer.set(sections[1], withoutPrice);
    await guestOnly();
    const read = await order(null);
    assert.deepEqual(await read(), [UNSEEN_BY_DEALER, UNSEEN_BY_DEALER]);

    dealer.set(sections[0], afterName);
    await visit(incomplete);
    assert.deepEqual(
      [await read(), await memory("10253"), await memory("10254")],
      [[UNSEEN_BY_DEALER, UNKNOWN_PRICE], [null, null, null, "ok"], [false, null, null, "ok"]],
      "the cut card was not seen as a dealer; the whole card beside it was, without a price"
    );
    await guestOnly();
    assert.deepEqual(
      [await read(), await memory("10253"), await memory("10254")],
      [[UNSEEN_BY_DEALER, UNKNOWN_PRICE], [null, null, null, "ok"], [null, true, null, "ok"]],
      "a failed sign-in after it remembers the whole card only"
    );

    dealer.set(sections[0], withColours);
    await visit(incomplete);
    assert.deepEqual([await read(), (await memory("10253"))[0]], [[COLOUR_REQUIRED, UNKNOWN_PRICE], true], "the whole card shows colours");
    dealer.set(sections[0], afterName);
    await visit(incomplete);
    assert.deepEqual([await read(), (await memory("10253"))[0]], [[COLOUR_REQUIRED, UNKNOWN_PRICE], true], "a second cut takes the colours back for nobody");
    await guestOnly();
    assert.deepEqual(await read(), [COLOUR_REQUIRED, UNKNOWN_PRICE]);

    dealer.set(sections[0], plainDealerCard(cards[0], 130));
    await visit(incomplete);
    assert.deepEqual(await read(), [[13000, null, "variant", null, null], UNKNOWN_PRICE], "the whole card read without a choice is the dealer view");
    dealer.set(sections[0], afterName);
    await visit(incomplete);
    assert.deepEqual(await read(), [[null, 13000, "unknown", null, null], UNKNOWN_PRICE], "and a cut after it leaves that known, with no price checked");
  });

  await t.test("a card cut after its dealer price, alone and behind a whole card of the same listing", async () => {
    const { sections, cards, dealer, visit, guestOnly, memory, itemOf, order } = await setup("procurement-cut-price");
    const whole = plainDealerCard(cards[0], 130);
    const other = plainDealerCard(cards[1], 171);
    const afterPrice = (page) => cutAfter(page, "грн</span>");
    const behind = (page, cut) => `${cutAfter(page, '<a class="btn-buy">Купить</a>\n    </div>')}\n    ${cardFrom(cut)}`;
    const cut = afterPrice(whole);
    assert.match(cut, /<span class="opt-price--close">Ваша цена: 130 грн<\/span>$/);
    const bought = [17100, null, "variant", null, null];

    dealer.set(sections[0], whole);
    dealer.set(sections[1], dealerSection(cards[1], 171, "B-01"));
    await guestOnly();
    const read = await order(null);

    dealer.set(sections[0], cut);
    dealer.set(sections[1], behind(other, cut));
    await visit();
    assert.deepEqual(
      [await read(), await memory("10253"), (await itemOf("10253")).costPrice],
      [[UNSEEN_BY_DEALER, bought], [null, null, null, "ok"], 130],
      "a cut card with its price whole is still no dealer view; the stored cost follows the listing as before"
    );
    await guestOnly();
    assert.deepEqual(await read(), [UNSEEN_BY_DEALER, [null, 17100, "unknown", null, null]]);

    dealer.set(sections[0], dealerSection(cards[0], 130, "817"));
    dealer.set(sections[1], other);
    await visit();
    assert.deepEqual(await read(), [COLOUR_REQUIRED, bought]);
    dealer.set(sections[0], cut);
    dealer.set(sections[1], behind(other, cut));
    await visit();
    assert.deepEqual(await read(), [COLOUR_REQUIRED, bought], "a cut card without the choice does not lift a choice the dealer showed");

    dealer.set(sections[0], whole);
    dealer.set(sections[1], other);
    await visit();
    assert.deepEqual(await read(), [[13000, null, "variant", null, null], bought]);

    dealer.set(sections[1], behind(other, cut));
    await visit();
    assert.deepEqual(await read(), [[13000, null, "variant", null, null], bought], "a whole card in one section counts beside a cut one in another");
    dealer.set(sections[0], afterPrice(plainDealerCard(cards[0], 125)));
    dealer.set(sections[1], other);
    await visit();
    assert.deepEqual(await read(), [[null, 12500, "unknown", null, null], bought], "a price read from a cut card alone is not a checked price");

    dealer.set(sections[1], behind(other, cutAfter(dealerSection(cards[0], 125, "817"), "<th>Артикул</th></tr>")));
    await visit();
    assert.deepEqual(await read(), [COLOUR_REQUIRED, bought], "a choice a cut card shows holds for a card known to have none");
    dealer.set(sections[1], other);
    await guestOnly();
    assert.deepEqual(await read(), [COLOUR_REQUIRED, [null, 17100, "unknown", null, null]], "and through a failed sign-in after it");
  });
});

test("procurement offers carry no absence of a choice over from a check without a readable run date", { skip: SKIP_REASON }, async () => {
  const { sections, cards, dealer, run, itemOf, order } = await liveDealer("procurement-undated", { selector: "" });
  const visit = async (warnings = [], options = {}) => {
    const result = await run(options);
    assert.deepEqual([result.status, result.crawl.warnings.map((warning) => warning.code)], ["ok", warnings]);
  };
  const guestOnly = () => visit(["dealer-login-failed"], { loginFailed: true });
  const unconfirmed = ["no-eligible-source", [["unknown", "identity-unconfirmed"]]];
  const bought = [17100, null, "variant", null, null];
  const remembered = [null, 17100, "unknown", null, null];

  dealer.set(sections[0], plainDealerCard(cards[0], 130));
  dealer.set(sections[1], plainDealerCard(cards[1], 171));
  await guestOnly();
  const read = await order(null);

  // The first date breaks a confirmed read without a choice, the other two the memory of one.
  for (const [index, runAt] of [null, "not-a-date", 1670000000000].entries()) {
    await visit();
    assert.deepEqual(await read(), [[13000, null, "variant", null, null], bought]);
    if (index > 0) await guestOnly();
    const row = await itemOf("10253");
    assert.deepEqual([row.dealerEvidence.choice, row.dealerEvidence.noChoiceBefore ?? null], index > 0 ? [null, true] : [false, null]);
    await strapi.db.query(SUPPLIER_ITEM_UID).update({ where: { id: row.id }, data: { dealerEvidence: { ...row.dealerEvidence, runAt } } });
    assert.deepEqual(await read(), [unconfirmed, index > 0 ? remembered : bought], `a check dated ${runAt} is refused`);

    await guestOnly();
    assert.deepEqual(await read(), [UNSEEN_BY_DEALER, remembered], "and proves nothing to the visit after it");
    await guestOnly();
    assert.deepEqual(await read(), [UNSEEN_BY_DEALER, remembered], "nor to the next one");
  }

  await visit();
  assert.deepEqual(await read(), [[13000, null, "variant", null, null], bought], "a whole dealer read brings the card back");
});

test("procurement offers take a card whose closing tag has no bracket for a card that was not read whole", { skip: SKIP_REASON }, async (t) => {
  const live = fixture("kalyanchik-dealer-listing-live.html").split("\n");
  // The saved dealer page up to the closing tag of its third card, which the response carries as far as `end`.
  const endingWith = (end) => `${live.slice(0, 50).join("\n")}\n      ${end}`;
  assert.match(live[50], /^\s*<\/div>$/);
  const open = ["</div", "</div ", "</div\n", "</div\t", '</div <a href="/next/">next</a>'];
  const closed = ["</div>", "</div >", "</div \n>"];
  const bought = [17100, null, "variant", null, null];
  const setup = async (name) => {
    const dealerRun = await liveDealer(name, { selector: "" });
    const visit = async (warnings = [], options = {}) => {
      const result = await dealerRun.run(options);
      assert.deepEqual([result.status, result.crawl.warnings.map((warning) => warning.code)], ["ok", warnings]);
    };
    const memory = async () => {
      const { costPrice, dealerEvidence: check } = await dealerRun.itemOf("10254");
      return [check.choice, check.noChoiceBefore ?? null, check.checkedCostKop, costPrice];
    };
    return { ...dealerRun, visit, guestOnly: () => visit(["dealer-login-failed"], { loginFailed: true }), memory };
  };

  // The first card without a choice, with the RRP the saved page gives its copy.
  const plainFirst = (cards) => plainDealerCard(cards[0], 130).replace("РРЦ: 999 грн", "РРЦ: 199 грн");

  await t.test("a colour choice the dealer showed before", async () => {
    const { sections, cards, dealer, visit, guestOnly, memory, order } = await setup("procurement-open-tag");
    dealer.set(sections[0], plainFirst(cards));
    dealer.set(sections[1], dealerSection(cards[1], 171, "B-01"));
    await guestOnly();
    const read = await order(null);

    for (const end of [...open, ...closed]) {
      dealer.set(sections[1], dealerSection(cards[1], 171, "B-01"));
      await visit();
      assert.deepEqual([await read(), await memory()], [[[13000, null, "variant", null, null], COLOUR_REQUIRED], [true, null, 17100, 171]]);
      dealer.set(sections[1], endingWith(end));
      await visit();
      // The saved page also holds a whole copy of the first card with colours, which holds for that card as before.
      assert.deepEqual(
        [await read(), await memory()],
        open.includes(end) ? [[COLOUR_REQUIRED, COLOUR_REQUIRED], [true, null, null, 171]] : [[COLOUR_REQUIRED, bought], [false, null, 17100, 171]],
        `the closing tag of the card arrived as ${JSON.stringify(end)}`
      );
    }
    dealer.set(sections[1], dealerSection(cards[1], 171, "B-01"));
    await visit();
    dealer.set(sections[1], endingWith("</div "));
    await visit();
    await guestOnly();
    assert.deepEqual(await read(), [COLOUR_REQUIRED, COLOUR_REQUIRED], "and a failed sign-in after such a card remembers no absence of the choice");
  });

  await t.test("a card no dealer view has shown yet", async () => {
    const { sections, cards, dealer, visit, guestOnly, memory, order } = await setup("procurement-open-tag-first");
    dealer.set(sections[0], plainFirst(cards));
    dealer.set(sections[1], endingWith("</div "));
    await guestOnly();
    const read = await order(null);
    assert.deepEqual(await read(), [UNSEEN_BY_DEALER, UNSEEN_BY_DEALER]);

    for (const end of open) {
      dealer.set(sections[1], endingWith(end));
      await visit();
      assert.deepEqual([await read(), await memory()], [[COLOUR_REQUIRED, UNSEEN_BY_DEALER], [null, null, null, 171]], `no first dealer view from ${JSON.stringify(end)}`);
      await guestOnly();
      assert.deepEqual((await read())[1], UNSEEN_BY_DEALER);
    }
    dealer.set(sections[1], endingWith("</div \n>"));
    await visit();
    assert.deepEqual([await read(), await memory()], [[COLOUR_REQUIRED, bought], [false, null, 17100, 171]], "the card with its closing tag whole is the dealer view");
    dealer.set(sections[1], endingWith("</div\n"));
    await visit();
    assert.deepEqual([await read(), await memory()], [[COLOUR_REQUIRED, [null, 17100, "unknown", null, null]], [null, true, null, 171]], "and what it proved outlives a cut after it, with no price checked");
  });
});

// The saved dealer page as far as its second card, crawled by the real supplier watch beside a section with one whole card.
const savedHose = async (name) => {
  const { sections, cards, dealer, run, itemOf, order } = await liveDealer(name);
  const live = fixture("kalyanchik-dealer-listing-live.html").split("\n");
  // The first section is the saved page as far as its second card; the copy is that card without its own closing tag.
  const whole = `${live.slice(0, 38).join("\n")}\n</div></main></body></html>`;
  const copy = live.slice(20, 37).join("\n");
  assert.match(live[37], /^\s*<\/div>$/);
  assert.match(copy, /^\s*<div class="productions-slider__card">[\s\S]*<table>[\s\S]*<td>817<\/td><\/tr>\s*<\/table>[\s\S]*<\/div>$/);
  const other = dealerSection(cards[1], 171, "B-01");
  const behind = (piece) => `${other.split("</div></main>")[0]}${piece}`;
  const neighbour = [17100, null, "card", "B-01", "verified"];

  dealer.set(sections[0], whole);
  dealer.set(sections[1], other);
  const first = await run();
  assert.equal(first.status, "ok", JSON.stringify(first.reason));
  const read = await order();
  // What the purchase gets for the first card after a run with `piece` behind the whole card of the second section.
  const after = async (piece, first = whole) => {
    dealer.set(sections[0], first);
    dealer.set(sections[1], piece === null ? other : behind(piece));
    const result = await run();
    assert.deepEqual([result.status, result.crawl.warnings], ["ok", []], "the run and its notices are what they were");
    const [offer, second] = await read();
    assert.deepEqual([second, (await itemOf("10253")).costPrice, (await itemOf("10254")).costPrice], [neighbour, 130, 171], "the whole card beside it and both stored costs are untouched");
    return offer;
  };
  return { live, whole, copy, after, draft: read.draft };
};

test("procurement offers let a cut copy of a dealer card dispute its SKU and its price and confirm neither", { skip: SKIP_REASON }, async () => {
  const { live, whole, copy, after } = await savedHose("procurement-cut-copy");
  const charged = (piece) => piece.replace("<table>", "<span>Доплата +20 грн</span><table>");
  const renumbered = (piece) => piece.replace(">817<", ">818<");
  const verified = [13000, null, "card", "817", "verified"];

  assert.deepEqual(await after(null), verified);
  assert.deepEqual(await after(copy), verified, "a cut copy that shows the same leaves the SKU verified and the card price in the sums");
  assert.deepEqual(await after(charged(copy)), [null, null, "variantRequired", "817", "verified"], "a surcharge on the cut copy takes the price out of the sums, not the SKU");
  assert.deepEqual(await after(renumbered(copy)), [13000, null, "card", null, "review"], "another SKU on the cut copy sends the SKU to a check, not the price");
  assert.deepEqual(await after(renumbered(charged(copy))), [null, null, "variantRequired", null, "review"], "both at once do both");
  assert.deepEqual(await after(null), verified, "without the copy the whole card stands, with nothing left of the dispute");

  const disputed = [13000, null, "card", null, "review"];
  for (const mark of ["<tr><td>", "<td>Синий</td><td>8", "<td>Синий</td><td>818", "<td>818</td"]) {
    assert.deepEqual(await after(cutAfter(renumbered(copy), mark)), verified, `a SKU cell of the copy cut after ${mark} is not read`);
  }
  assert.deepEqual(await after(`${cutAfter(renumbered(copy), "<td>818</td")} `), verified, "nor is a cell whose closing tag has no bracket");
  for (const mark of ["<td>818</td>", "<td>818</td></tr>"]) {
    assert.deepEqual(await after(cutAfter(renumbered(copy), mark)), disputed, `a row with both cells closed is, with or without its end: ${mark}`);
  }
  assert.deepEqual(await after(cutAfter(copy, "<td>817</td>")), verified, "the same SKU in such a row disputes nothing");
  assert.deepEqual(await after(cutAfter(renumbered(copy).replace(">Синий<", ">Красный<"), "<td>818</td>")), verified, "nor does a SKU of another colour");
  assert.deepEqual(await after(cutAfter(charged(copy), "+20 грн")), [null, null, "variantRequired", "817", "verified"], "a price sign counts as far as it arrived");

  const unlabelled = whole.replace("<td>817</td>", "<td></td>");
  assert.deepEqual(await after(null, unlabelled), [13000, null, "card", null, "missing"]);
  assert.deepEqual(await after(copy, unlabelled), [13000, null, "card", null, "missing"], "the cut copy fills no SKU the whole card lacks");
  assert.deepEqual(await after(cutAfter(copy, "<td>817</td>"), unlabelled), [13000, null, "card", null, "missing"], "nor does a row of it left open");
  const withoutCard = `${live.slice(0, 20).join("\n")}\n</div></main></body></html>`;
  assert.deepEqual(await after(copy, withoutCard), [null, 13000, "unknown", null, "review"], "and alone it gives no SKU and no checked price");

  // With the SKU column first a SKU alone names no colour and is no amount: the card price stays in the sums.
  const turned = (piece) =>
    piece.replace("<th>Цвет</th><th>Артикул</th>", "<th>Артикул</th><th>Цвет</th>").replace(/<td>Синий<\/td><td>(\d*)<\/td>/, "<td>$1</td><td>Синий</td>");
  const unclear = (piece) => piece.replace("<table>", "<span>170 грн</span><table>");
  assert.match(turned(copy), /<th>Артикул<\/th><th>Цвет<\/th><\/tr>\s*<tr><td>817<\/td><td>Синий<\/td><\/tr>/);
  for (const first of [whole, turned(whole)]) {
    assert.deepEqual(await after(null, first), verified);
    assert.deepEqual(await after(cutAfter(turned(copy), "<td>817</td>"), first), verified, "the SKU of a row left open is no amount");
    assert.deepEqual(await after(cutAfter(turned(copy), "<td>81"), first), verified);
    assert.deepEqual(await after(cutAfter(turned(renumbered(copy)), "<td>818</td>"), first), verified, "another SKU without its colour disputes nothing");
    assert.deepEqual(await after(cutAfter(turned(renumbered(copy)), "<td>818</td><td>Синий</td>"), first), disputed, "beside its colour it does, before the row ends");
    assert.deepEqual(await after(cutAfter(turned(renumbered(copy)), "<td>Синий</td></tr>"), first), disputed);
    assert.deepEqual(
      await after(cutAfter(charged(turned(copy)), "<td>817</td>"), first),
      [null, null, "variantRequired", "817", "verified"],
      "a surcharge before the table still asks for the price of the colour"
    );
    assert.deepEqual(
      await after(cutAfter(unclear(turned(copy)), "<td>817</td>"), first),
      [null, null, "unknown", "817", "verified"],
      "an unclear amount before the table still leaves the price unconfirmed"
    );
    assert.deepEqual(await after(cutAfter(turned(renumbered(copy)).replace(">Синий<", ">Красный<"), "<td>Красный</td>"), first), verified, "a SKU of another colour disputes nothing");
  }
  assert.deepEqual(await after(null), verified);
});

test("procurement offers leave out a SKU that shares its cell with an amount and take the card price out of the sums", { skip: SKIP_REASON }, async () => {
  const { whole, copy, after } = await savedHose("procurement-mixed-sku");
  const verified = [13000, null, "card", "817", "verified"];
  const charge = "<b>817</b><div>Доплата +20 грн</div>";
  const amount = "<b>817</b><div>170 грн</div>";
  const withSku = (piece, sku) => piece.replace("<td>817</td>", `<td>${sku}</td>`);
  const turned = (piece) =>
    piece.replace("<th>Цвет</th><th>Артикул</th>", "<th>Артикул</th><th>Цвет</th>").replace(/<td>Синий<\/td><td>(.*?)<\/td>/, "<td>$1</td><td>Синий</td>");
  const noPrice = (scope, sku = [null, "review"]) => [null, null, scope, ...sku];
  const kept = ["817", "verified"];

  for (const order of [(piece) => piece, turned]) {
    assert.deepEqual(await after(null, order(whole)), verified);
    assert.deepEqual(await after(null, order(withSku(whole, "817 Доплата +20 грн"))), noPrice("variantRequired"), "a surcharge written beside the SKU");
    assert.deepEqual(await after(null, order(withSku(whole, charge))), noPrice("variantRequired"), "a surcharge in a block of its own in the SKU cell");
    assert.deepEqual(await after(null, order(withSku(whole, "817 170 грн"))), noPrice("unknown"), "an amount written beside the SKU");
    assert.deepEqual(await after(null, order(withSku(whole, amount))), noPrice("unknown"), "an amount in a block of its own in the SKU cell");
    assert.deepEqual(await after(null, order(withSku(whole, "00817-Z"))), [13000, null, "card", "00817-Z", "verified"], "a code without an amount is a SKU");
    assert.deepEqual(await after(null, order(withSku(whole, "+50"))), [13000, null, "card", "+50", "verified"]);
  }

  // A copy of the card cut inside its table, behind the whole card that shows 817.
  for (const first of [whole, turned(whole)]) {
    assert.deepEqual(await after(cutAfter(turned(copy), "<td>817</td>"), first), verified);
    assert.deepEqual(
      await after(cutAfter(turned(withSku(copy, charge)), `<td>${charge}</td>`), first),
      noPrice("variantRequired", kept),
      "a surcharge in the SKU cell of a row left open takes the price out and, without its colour, no SKU"
    );
    assert.deepEqual(await after(cutAfter(turned(withSku(copy, amount)), `<td>${amount}</td>`), first), noPrice("unknown", kept), "an amount there leaves the price unconfirmed");
    assert.deepEqual(await after(cutAfter(withSku(copy, charge), `<td>Синий</td><td>${charge}`), first), noPrice("variantRequired", kept), "a SKU cell that was not closed disputes no SKU");
    assert.deepEqual(await after(cutAfter(turned(withSku(copy, charge)), `<td>${charge}</td><td>Синий</td>`), first), noPrice("variantRequired"), "beside its colour it takes the SKU out too");
    assert.deepEqual(await after(cutAfter(withSku(copy, "817 170 грн"), "<td>817 170 грн</td>"), first), noPrice("unknown"));
    assert.deepEqual(
      await after(cutAfter(turned(withSku(copy, charge)).replace(">Синий<", ">Красный<"), "<td>Красный</td>"), first),
      noPrice("variantRequired", kept),
      "such a cell of another colour leaves the SKU"
    );
  }
  assert.deepEqual(await after(null), verified, "without the copy the whole card stands, with nothing left of it");
});

test("procurement offers read an amount in a SKU cell as the cell shows it and keep a code that holds the letters of a currency", { skip: SKIP_REASON }, async () => {
  const { whole, copy, after } = await savedHose("procurement-shown-amount");
  const charge = "817 <b>+20</b><span hidden>old</span> грн";
  const amount = "817 170<span hidden>old</span>грн";
  const withSku = (piece, sku) => piece.replace("<td>817</td>", `<td>${sku}</td>`);
  const turned = (piece) =>
    piece.replace("<th>Цвет</th><th>Артикул</th>", "<th>Артикул</th><th>Цвет</th>").replace(/<td>Синий<\/td><td>(.*?)<\/td>/, "<td>$1</td><td>Синий</td>");
  const priced = (sku) => [13000, null, "card", sku, "verified"];
  const noPrice = (scope, sku = [null, "review"]) => [null, null, scope, ...sku];
  const kept = ["817", "verified"];
  const seen = {};
  const expected = {};
  const check = async (label, piece, first, result) => {
    seen[label] = await after(piece, first);
    expected[label] = result;
  };

  for (const [name, order] of [["colour first", (piece) => piece], ["SKU first", turned]]) {
    const first = order(whole);
    await check(`${name}: a number alone`, null, first, priced("817"));
    await check(`${name}: a surcharge shown across a fragment that is not rendered`, null, order(withSku(whole, charge)), noPrice("variantRequired"));
    await check(`${name}: an amount shown across such a fragment`, null, order(withSku(whole, amount)), noPrice("unknown"));
    await check(`${name}: a surcharge only the markup holds`, null, order(withSku(whole, "817<span hidden> +20 грн</span>")), noPrice("variantRequired", kept));
    for (const sku of ["AQUAH2O-817", "817UAHtest", "aquah2o-817", "00817-Z"]) await check(`${name}: the code ${sku}`, null, order(withSku(whole, sku)), priced(sku));
    await check(`${name}: a code across inline tags`, null, order(withSku(whole, "817<i>UAH</i>test")), priced("817UAHtest"));
    for (const sku of ["817 грн170", "817 170грн", "817 UAH170", "817 170UAH"]) await check(`${name}: the amount in ${sku}`, null, order(withSku(whole, sku)), noPrice("unknown"));
    await check(`${name}: the surcharge in 817 +20грн`, null, order(withSku(whole, "817 +20грн")), noPrice("variantRequired"));

    await check(`${name}: a cut SKU cell with the surcharge, without its colour`, cutAfter(turned(withSku(copy, charge)), `<td>${charge}</td>`), first, noPrice("variantRequired", kept));
    await check(`${name}: a cut SKU cell with the amount, without its colour`, cutAfter(turned(withSku(copy, amount)), `<td>${amount}</td>`), first, noPrice("unknown", kept));
    await check(`${name}: a SKU cell with the surcharge that was not closed`, cutAfter(withSku(copy, charge), `<td>Синий</td><td>${charge}`), first, noPrice("variantRequired", kept));
    await check(`${name}: the surcharge beside its colour in a row left open`, cutAfter(turned(withSku(copy, charge)), `<td>${charge}</td><td>Синий</td>`), first, noPrice("variantRequired"));
    await check(`${name}: the amount beside its colour in a row left open`, cutAfter(withSku(copy, amount), `<td>${amount}</td>`), first, noPrice("unknown"));
    await check(`${name}: a cut code that holds the letters of a currency`, cutAfter(turned(withSku(copy, "817UAHtest")), "<td>817UAHtest</td>"), first, priced("817"));
  }
  await check("without the copy", null, whole, priced("817"));
  assert.deepEqual(seen, expected);
});

test("procurement offers read a dealer row as its markup shows it again and take no code from a number after the recommended price label", { skip: SKIP_REASON }, async () => {
  const { whole, after } = await savedHose("procurement-shown-again");
  const unseen = (inner) => `<span style="visibility:hidden">${inner}</span>`;
  const seenAgain = (inner) => `<span style="visibility:visible">${inner}</span>`;
  const withColour = (colour) => whole.replace("<td>Синий</td>", `<td>${colour}</td>`);
  const withSku = (sku) => whole.replace("<td>817</td>", `<td>${sku}</td>`);
  const withNote = (note) => whole.replace("<th>Артикул</th>", "<th>Артикул</th><th>Примітка</th>").replace("<td>817</td>", `<td>817</td><td>${note}</td>`);
  const verified = [13000, null, "card", "817", "verified"];
  const noPrice = (scope, sku = [null, "review"]) => [null, null, scope, ...sku];
  const kept = ["817", "verified"];
  const expected = {
    "the colour whole": [whole, verified],
    "a colour of which only its end shows again": [withColour(unseen(`Син${seenAgain("ий")}`)), [13000, null, "card", null, "review"]],
    "an approximate recommended price in the SKU cell": [withSku("817 РРЦ: ≈ 170"), noPrice("unknown")],
    "a recommended price in brackets after a space": [withSku("817 РРЦ : (170)"), noPrice("unknown")],
    "a recommended price whose sign stands in a tag": [withSku("817 РРЦ: <em>≈</em> 170"), noPrice("unknown")],
    "a recommended price whose number shows again": [withSku(`817 РРЦ: ${unseen(`x${seenAgain("170")}`)}`), noPrice("unknown")],
    "a surcharge beside such a price": [withSku("817 +20 грн РРЦ: ≈ 170"), noPrice("unknown")],
    "an amount whose currency shows again": [withNote(`за 170${unseen(`x${seenAgain(" грн")}`)}`), noPrice("unknown", kept)],
    "one surcharge across text that is not rendered": [withNote("+20<span hidden>x</span> грн"), noPrice("variantRequired", kept)],
    "a surcharge across an amount that is not rendered": [withNote("+20<span hidden>170 грн</span> грн"), noPrice("unknown", kept)],
  };
  const seen = {};
  for (const [label, [page, result]] of Object.entries(expected)) seen[label] = [page, await after(null, page)];
  assert.deepEqual(seen, expected);
});

test("procurement offers read a dealer row by its lines, its whole words and its one signed amount, and take no colour across a hidden gap", { skip: SKIP_REASON }, async () => {
  const { whole, after } = await savedHose("procurement-lines-and-words");
  const unseen = (inner) => `<span style="visibility:hidden">${inner}</span>`;
  const withColour = (colour) => whole.replace("<td>Синий</td>", `<td>${colour}</td>`);
  const withSku = (sku) => whole.replace("<td>817</td>", `<td>${sku}</td>`);
  const withNote = (note) => whole.replace("<th>Артикул</th>", "<th>Артикул</th><th>Примітка</th>").replace("<td>817</td>", `<td>817</td><td>${note}</td>`);
  const verified = [13000, null, "card", "817", "verified"];
  const noPrice = (scope, sku = [null, "review"]) => [null, null, scope, ...sku];
  const kept = ["817", "verified"];
  const expected = {
    "the row whole": [whole, verified],
    "a recommended price after a row of dots": [withSku("817 РРЦ .... 170"), noPrice("unknown")],
    "a recommended price after a dash and a bracket": [withSku("817 РРЦ: — (≈ 170)"), noPrice("unknown")],
    "one surcharge in the SKU cell around text that is not rendered": [withSku("817 +20<span hidden>x</span>,50 грн"), noPrice("variantRequired")],
    "one surcharge in the SKU cell around a template": [withSku("817 +20<template>x</template>,50 грн"), noPrice("variantRequired")],
    "an amount that is not rendered inside such a surcharge": [withSku("817 +20<span hidden>170 грн</span>,50 грн"), noPrice("unknown")],
    "a currency written across parts that are and are not rendered": [withNote("за 170<span hidden> г</span>р<span hidden>н</span>"), noPrice("unknown", kept)],
    "a price word written across such parts": [withNote("ц<span hidden>і</span>н<span hidden>а</span> 170"), noPrice("unknown", kept)],
    "an amount that is not rendered beside another such fragment": [withNote("+20 грн <span hidden>170 грн</span><span hidden>x</span>"), noPrice("unknown", kept)],
    "a colour whose parts an inline tag joins": [withColour("Си<label>ний</label>"), verified],
    "a colour whose parts a block tag with an inline style joins": [withColour('Си<div style="display:inline">ний</div>'), verified],
    "a colour whose parts a block style parts": [withColour('Си<span style="display:block">ний</span>'), [13000, null, "card", null, "missing"]],
    "a colour with a hidden sign between its shown parts": [withColour(`Си${unseen("x")}ний`), [13000, null, "card", null, "review"]],
    "a colour with a sign that never renders between its parts": [withColour("Си<span hidden>x</span>ний"), verified],
  };
  const seen = {};
  for (const [label, [page, result]] of Object.entries(expected)) seen[label] = [page, await after(null, page)];
  assert.deepEqual(seen, expected);
});

test("procurement offers read an amount by the words inline tags leave whole, pass a hint that names no amount inside one surcharge and take no ID for a colour against a hint", { skip: SKIP_REASON }, async () => {
  const { whole, after } = await savedHose("procurement-words-and-hints");
  const gap = 'Си<span style="visibility:hidden">x</span>ний';
  const picked = (hint = "") => `<input type="radio" name="option[1]" value="7"><span${hint}>${gap}</span>`;
  const withColour = (colour) => whole.replace("<td>Синий</td>", `<td>${colour}</td>`);
  const withSku = (sku) => whole.replace("<td>817</td>", `<td>${sku}</td>`);
  const withNote = (note) => whole.replace("<th>Артикул</th>", "<th>Артикул</th><th>Примітка</th>").replace("<td>817</td>", `<td>817</td><td>${note}</td>`);
  const verified = [13000, null, "card", "817", "verified"];
  const unchecked = [13000, null, "card", null, "review"];
  const noPrice = (scope, sku = [null, "review"]) => [null, null, scope, ...sku];
  const kept = ["817", "verified"];
  const expected = {
    "a colour with a hidden sign that the ID of its option picks": [withColour(picked()), verified],
    "the same colour with a hint that names that option": [withColour(picked(' title="Синий"')), verified],
    "the same colour with a hint that names the other spelling": [withColour(picked(' title="Си ний"')), unchecked],
    "the same colour with a hint of each spelling": [withColour(`<img alt="Си ний">${picked(' title="Синий"')}`), unchecked],
    "a hint that names the option with no ID beside it": [withColour(`<span title="Синий">${gap}</span>`), unchecked],
    "one surcharge in the SKU cell around a hidden sign with a hint that names no amount": [withSku('817 +<span hidden title="Blue">x</span>20 грн'), noPrice("variantRequired")],
    "the same sign with its hint inside the fraction": [withSku('817 +20<span hidden title="Blue">x</span>,50 грн'), noPrice("variantRequired")],
    "a hidden sign whose hint names an amount inside the surcharge": [withSku('817 +20<span hidden title="170 грн">x</span>,50 грн'), noPrice("unknown")],
    "a currency an inline tag splits": [withNote("за 170 г<ins>рн</ins>"), noPrice("unknown", kept)],
    "a currency a label splits": [withNote("за 170 г<label>рн</label>"), noPrice("unknown", kept)],
    "a currency code an inline tag splits": [withNote("за 170 U<ins>AH</ins>"), noPrice("unknown", kept)],
    "a price word an inline tag splits": [withNote("ці<ins>на</ins> 170"), noPrice("unknown", kept)],
    "such an amount beside a surcharge": [withNote("+20 грн за 170 г<ins>рн</ins>"), noPrice("unknown", kept)],
    "one surcharge whose currency an inline tag splits": [withNote("+20 г<ins>рн</ins>"), noPrice("variantRequired", kept)],
    "letters a line break parts": [withNote("за 170 г<br>рн"), verified],
    "letters a block style parts": [withNote('за 170 г<ins style="display:block">рн</ins>'), verified],
    "a currency an inline tag splits beside the code": [withSku("817 за 170 г<ins>рн</ins>"), noPrice("unknown")],
    "a price word an inline tag splits beside the code": [withSku("817 ці<ins>на</ins> 170"), noPrice("unknown")],
    "such an amount beside a surcharge and the code": [withSku("817 +20 грн за 170 г<ins>рн</ins>"), noPrice("unknown")],
    "a code an inline tag splits": [withSku("817<ins>-B</ins>"), unchecked],
    "the row whole": [whole, verified],
  };
  const seen = {};
  for (const [label, [page]] of Object.entries(expected)) seen[label] = [page, await after(null, page)];
  assert.deepEqual(seen, expected);
});

test("procurement offers read a hidden fragment line by line, keep an amount of its own beside a surcharge where a tag ends its currency and pass a hidden sign after a decimal separator", { skip: SKIP_REASON }, async () => {
  const { whole, after } = await savedHose("procurement-hidden-lines");
  const withSku = (sku) => whole.replace("<td>817</td>", `<td>${sku}</td>`);
  const withNote = (note) => whole.replace("<th>Артикул</th>", "<th>Артикул</th><th>Примітка</th>").replace("<td>817</td>", `<td>817</td><td>${note}</td>`);
  const verified = [13000, null, "card", "817", "verified"];
  const noPrice = (scope, sku = [null, "review"]) => [null, null, scope, ...sku];
  const kept = ["817", "verified"];
  const struck = "<del>170 грн</del><ins>уточнюйте</ins>";
  const expected = {
    "a hidden amount before a line break inside the code": [withSku('8<span hidden title="Blue">170 грн<br>опт</span>17'), noPrice("unknown", kept)],
    "a hidden amount in a block of its own inside the code": [withSku('8<span style="display:none" title="Blue"><div>170 грн</div><div>опт</div></span>17'), noPrice("unknown", kept)],
    "a hidden price word after a line break inside the code": [withSku('8<span hidden title="Blue">опт<br>ціна 170</span>17'), noPrice("unknown")],
    "a hidden amount before a block style inside the code": [withSku('8<span hidden>170 UAH<span style="display:block">label</span></span>17'), noPrice("unknown", kept)],
    "a hidden amount in a fragment of its own inside the code": [withSku("8<span hidden><u hidden>170 грн</u>z</span>17"), noPrice("unknown", kept)],
    "a hidden amount before a line break inside a surcharge": [withSku('817 +20<span hidden title="Blue">170 грн<br>опт</span>,50 грн'), noPrice("unknown")],
    "hidden lines of plain words inside the code": [withSku('8<span hidden title="Blue">опис<br>опт</span>17'), verified],
    "hidden lines of plain words inside a surcharge": [withSku('817 +20<span hidden title="Blue">опис<br>опт</span>,50 грн'), noPrice("variantRequired")],
    "a hidden price word after a line break beside a surcharge in a note": [withNote("+20 грн <span hidden>опт<br>ціна 170</span>"), noPrice("unknown", kept)],
    "a struck amount before a note in a tag of its own": [withSku(`817 ${struck}`), noPrice("unknown")],
    "the same after a surcharge": [withSku(`817 +20 грн ${struck}`), noPrice("unknown")],
    "the same before a surcharge": [withSku(`817 ${struck} +20 грн`), noPrice("unknown")],
    "one surcharge whose currency an inline tag splits beside the code": [withSku("817 +20 г<ins>рн</ins>"), noPrice("variantRequired")],
    "one surcharge whose fraction an inline tag holds": [withSku("817 +20,<ins>50</ins> грн"), noPrice("variantRequired")],
    "a code with the letters of a currency": [withSku("AQUAH2O-817"), [13000, null, "card", "AQUAH2O-817", "verified"]],
    "a hidden sign after the comma of a surcharge": [withSku('817 +20,<span hidden title="Blue">x</span>50 грн'), noPrice("variantRequired")],
    "a hidden sign after the point of a surcharge": [withSku('817 +20.<span hidden title="Blue">x</span>50 грн'), noPrice("variantRequired")],
    "a template after the comma of a surcharge": [withSku("817 +20,<template>x</template>50 грн"), noPrice("variantRequired")],
    "a hidden sign whose hint names an amount after the comma": [withSku('817 +20,<span hidden title="170 грн">x</span>50 грн'), noPrice("unknown")],
    "the row whole": [whole, verified],
  };
  const seen = {};
  for (const [label, [page]] of Object.entries(expected)) seen[label] = [page, await after(null, page)];
  assert.deepEqual(seen, expected);
});

// A saved hose page whose first card is read again with another SKU cell or note, in either order of its columns.
const hoseDrafts = async (name) => {
  const { whole, copy, after, draft } = await savedHose(name);
  const withSku = (piece, sku) => piece.replace("<td>817</td>", `<td>${sku}</td>`);
  const withNote = (piece, note) =>
    piece.replace("<th>Артикул</th>", "<th>Артикул</th><th>Примітка</th>").replace("<td>817</td>", `<td>817</td><td>${note}</td>`);
  const turned = (piece) =>
    piece.replace("<th>Цвет</th><th>Артикул</th>", "<th>Артикул</th><th>Цвет</th>").replace(/<td>Синий<\/td><td>(.*?)<\/td>/, "<td>$1</td><td>Синий</td>");
  const url = `${dealerBase}10253_shlang_hornet_silikon/`;
  // What the purchase gets for the first card, what its dealer is sent, what the operator is told of it and the purchase sum.
  const drafted = async (piece, first) => {
    const offer = await after(piece, first);
    const plan = await draft();
    const [row, beside] = plan.lists[0].rows;
    const [block] = plan.dealerBlocks;
    const [item, other] = block.items;
    assert.deepEqual([plan.lists.length, plan.dealerBlocks.length, block.items.length], [1, 1, 2]);
    assert.deepEqual([other.sku, beside.offer.warnings, beside.offer.purchaseKop], ["B-01", [], 17100], "the other card is sent and priced as before");
    assert.doesNotMatch(JSON.stringify(block), /грн|UAH|ціна|РРЦ|hidden|review|звірк|(?<!\d)170(?!\d)/i, "the dealer copy holds no amount and no notice");
    if (item.sku === null) assert.doesNotMatch(block.text, /(?<![\d-])817(?!\d)/, "no part of the cell is sent for a SKU");
    return [offer, [item.model, item.color, item.sku, item.quantity, item.url], row.offer.warnings, row.offer.reason, plan.totals.purchaseKop];
  };
  const sent = (sku) => ["21653", "Синий", sku, 1, url];
  const clean = (sku = "817") => [[13000, null, "card", sku, "verified"], sent(sku), [], "card-price", 30100];
  const review = (scope = "unknown", reason = "price-unconfirmed") => [[null, null, scope, null, "review"], sent(null), ["color-sku-review"], reason, null];
  const kept = (scope = "unknown", reason = "price-unconfirmed") => [[null, null, scope, "817", "verified"], sent("817"), [], reason, null];
  return { whole, copy, withSku, withNote, turned, drafted, clean, review, kept, after, draft };
};

test("procurement offers send the dealer no SKU where a price mark that is not rendered makes an amount with the digits its cell shows", { skip: SKIP_REASON }, async () => {
  const { whole, copy, withSku, turned, drafted, review, ...rows } = await hoseDrafts("procurement-hidden-mark");
  const [clean, kept] = [rows.clean(), rows.kept()];
  const marks = {
    "a hidden currency between the digits": "817,<span hidden>грн</span>170",
    "a hidden currency code between the digits": "817.<span hidden>UAH</span>170",
    "a hidden price word before the digits": "817, <span hidden>ціна:</span> 170",
    "a hidden recommended price label before the digits": "817. <span hidden>РРЦ:</span> 170",
    "a hidden currency split between fragments": "817,<span hidden>гр</span><i hidden>н</i>170",
    "a hidden price word split between fragments": "817, <span hidden>ці</span><i hidden>на:</i> 170",
    "a hidden currency between digits and the letters of a code": "170<span hidden>грн</span>AB",
  };
  const amount = "817<span hidden>170 грн</span>";
  const expected = {};
  const seen = {};
  const check = async (label, piece, first, result) => {
    seen[label] = await drafted(piece, first);
    expected[label] = result;
  };
  for (const [name, order] of [["colour first", (piece) => piece], ["SKU first", turned]]) {
    const first = order(whole);
    await check(`${name}: the row whole`, null, first, clean);
    for (const [label, mark] of Object.entries(marks)) await check(`${name}: ${label}`, null, order(withSku(whole, mark)), review());
    await check(`${name}: a hidden currency after a shown surcharge`, null, order(withSku(whole, "817 +20<span hidden>грн</span>")), review("variantRequired", "variant-price-required"));
    await check(`${name}: an amount that is hidden whole`, null, order(withSku(whole, amount)), kept);
    await check(`${name}: an amount hidden whole inside the code`, null, order(withSku(whole, "8<span hidden>170 грн<br>опт</span>17")), kept);
    await check(`${name}: hidden words that name no price`, null, order(withSku(whole, "817<span hidden>оп</span><i hidden>ис</i>")), clean);

    // A copy of the card cut inside its table, behind the whole card that shows 817.
    const [mark] = Object.values(marks);
    await check(`${name}: a cut row with the mark beside its colour`, cutAfter(withSku(copy, mark), `<td>${mark}</td>`), first, review());
    await check(`${name}: a cut row with the colour after the mark`, cutAfter(turned(withSku(copy, mark)), `<td>${mark}</td><td>Синий</td>`), first, review());
    await check(`${name}: a cut SKU cell with the mark, without its colour`, cutAfter(turned(withSku(copy, mark)), `<td>${mark}</td>`), first, kept);
    await check(
      `${name}: a cut row with the mark beside another colour`,
      cutAfter(turned(withSku(copy, mark)).replace(">Синий<", ">Красный<"), "<td>Красный</td>"),
      first,
      kept
    );
    await check(`${name}: a cut row with an amount hidden whole`, cutAfter(withSku(copy, amount), `<td>${amount}</td>`), first, kept);
  }
  await check("the whole card alone again", null, whole, clean);
  assert.deepEqual(seen, expected);
});

test("procurement offers send the dealer no SKU where a cell may show a part of an amount, a sign of one or digits a price hint names", { skip: SKIP_REASON }, async () => {
  const { whole, copy, withSku, withNote, turned, drafted, clean, review, kept } = await hoseDrafts("procurement-amount-parts");
  const surcharge = ["variantRequired", "variant-price-required"];
  const part = "817,<span hidden>грн1</span>70";
  const hint = '817,<span hidden title="грн">x</span>170';
  const cells = {
    "a hidden currency in fragments a space parts": ["817,<span hidden>гр</span> <i hidden>н</i>170", review()],
    "a hidden currency code in fragments a no-break space parts": ["817,<span hidden>U</span>&nbsp;<i hidden>AH</i>170", review()],
    "a hidden price word in fragments a space parts": ["817,<span hidden>ці</span> <i hidden>на:</i>170", review()],
    "a hidden currency beside a hint that names no amount": ['817,<span hidden>гр</span><i hidden title="Blue">н</i>170', review()],
    "a hidden price left open by its comma before shown digits": ["817 <span hidden>ціна 170,</span>50", review()],
    "a hidden recommended price left open by its point": ["817 <span hidden>РРЦ 170.</span>50", review()],
    "a hidden surcharge left open by its comma after a shown plus": ["817 +<span hidden>₴20,</span>50", review(...surcharge)],
    "a shown surcharge whose fraction and currency are hidden": ["817 +20,<span hidden>50 грн</span>", review(...surcharge)],
    "digits shown after a hidden currency and digit": [part, review()],
    "a plus shown before a hidden surcharge": ["817 +<span hidden>20 грн</span>", review(...surcharge)],
    "a number shown before a hidden word for a surcharge": ["817 20<span hidden> доплата</span>", review(...surcharge)],
    "a hint of a currency on a hidden sign between the digits": [hint, review()],
    "a hint of a currency on hidden words between the digits": ['817,<span hidden title="грн">опис товару</span>170', review()],
    "a hint of a currency on shown digits": ['817<span title="грн">170</span>', review()],
    "a picture whose hint names a currency between the digits": ['817,<img alt="грн">170', review()],
    "a hidden amount whose currency carries a hint that names no amount": ['<span hidden>170 <abbr title="Українська гривня">грн</abbr></span>817', kept()],
    "a hidden price that is whole": ["817 <span hidden>ціна 170,50</span>", kept()],
    "a hidden recommended price before the code": ["<span hidden>РРЦ 170</span>817", kept()],
    "a hint that is a whole price of its own": ['817<span title="грн 170"></span>', kept()],
    "a hidden word for a surcharge beside one code": ["817<span hidden>доплата</span>", kept(...surcharge)],
    "hidden letters of a currency a tag joins to other letters": ["817<span hidden>UAH<b>test</b></span>", clean()],
    "a hint that names no amount between the digits": ['817,<span hidden title="Blue">x</span>55', clean("817,55")],
    "a code with a plus and no price mark": ["+50", clean("+50")],
  };
  const notes = {
    "one surcharge with its price word across a hidden sign": ["ціна +20,<span hidden>x</span>50 грн", kept(...surcharge)],
    "the same beside a recommended price": ["ціна +20,<span hidden>x</span>50 грн, РРЦ 170", kept()],
    "a hidden currency in fragments a space parts": ["за 170 <span hidden>гр</span> <i hidden>н</i>", kept()],
    "a hint of a currency on shown digits": ['за <span title="грн">170</span>', kept()],
    "hidden words in fragments a space parts": ["за 170 <span hidden>оп</span> <i hidden>ис</i>", clean()],
  };
  const expected = {};
  const seen = {};
  const check = async (label, piece, first, result) => {
    seen[label] = await drafted(piece, first);
    expected[label] = result;
  };
  for (const [name, order] of [["colour first", (piece) => piece], ["SKU first", turned]]) {
    const first = order(whole);
    await check(`${name}: the row whole`, null, first, clean());
    for (const [label, [sku, result]] of Object.entries(cells)) await check(`${name}: ${label}`, null, order(withSku(whole, sku)), result);
    for (const [label, [note, result]] of Object.entries(notes)) await check(`${name}: a note with ${label}`, null, order(withNote(whole, note)), result);

    // A copy of the card cut inside its table, behind the whole card that shows 817.
    for (const [label, sku] of [["digits after a hidden currency", part], ["a hint of a currency", hint]]) {
      await check(`${name}: a cut row with ${label} beside its colour`, cutAfter(withSku(copy, sku), `<td>${sku}</td>`), first, review());
      await check(`${name}: a cut SKU cell with ${label}, without its colour`, cutAfter(turned(withSku(copy, sku)), `<td>${sku}</td>`), first, kept());
    }
  }
  await check("the whole card alone again", null, whole, clean());
  assert.deepEqual(seen, expected);
});

test("procurement offers send the dealer no SKU where a cell shows letters of a price word or figures a hidden amount runs on into, and let no hint part a word", { skip: SKIP_REASON }, async () => {
  const { whole, copy, withSku, withNote, turned, drafted, clean, review, kept } = await hoseDrafts("procurement-price-words");
  const surcharge = ["variantRequired", "variant-price-required"];
  const letters = "817 гр<span hidden>н</span>";
  const inside = "8<span hidden>грн1</span>17";
  const cells = {
    "the last letter of a currency hidden": [letters, review()],
    "the same under a hint of the currency": ['817 гр<span hidden title="грн">н</span>', review()],
    "the same under a hint that stands for a picture": ['817 гр<span hidden alt="грн">н</span>', review()],
    "the first letter of a currency code hidden": ["<span hidden>U</span>AH 817", review()],
    "the end of a price word hidden": ["ці<span hidden>на</span> 817", review()],
    "the end of a word for a surcharge hidden": ["допл<span hidden>ата</span> 817", review(...surcharge)],
    "a hidden currency and figure inside the code": [inside, review()],
    "a hidden currency code and figure inside the code": ["8<span hidden>UAH1</span>17", review()],
    "a hidden price after a line break inside the code": ["8<span hidden>опт<br>ціна 170</span>17", review()],
    "a hidden amount with an end of its own inside the code": ["8<span hidden>170 грн<br>опт</span>17", kept()],
    "a hidden recommended price before the code": ["<span hidden>РРЦ 170</span>817", kept()],
    "a hidden amount after the code": ["817<span hidden>170 грн</span>", kept()],
    "hidden words inside the code": ["8<span hidden>опис</span>17", clean()],
    "a hidden word with a hint that names no amount among its letters": ['817<span hidden>UAH<b title="Blue">test</b></span>', clean()],
    "the same with the hint that stands for a picture": ['817<span hidden>UAH<b alt="Blue">test</b></span>', clean()],
    "a hidden currency beside a hidden letter": ["817,<span hidden>грн</span><i hidden>x</i>55", clean("817,55")],
  };
  const notes = {
    "a hint of a currency on a hidden sign before the digits": ['за <span hidden title="грн">x</span>170', kept()],
    "the same hint that stands for a picture": ['за <span hidden alt="грн">x</span>170', kept()],
    "a hidden currency before the digits": ["за <span hidden>грн</span>170", kept()],
    "a hint that names no amount on a hidden sign": ['за <span hidden title="Blue">x</span>170', clean()],
    "a hidden price beside another hidden fragment after a surcharge": ["+20 грн <i hidden>old</i><span hidden>ціна 170</span>", kept()],
    "the same under a hint that names no amount": ['+20 грн <i hidden>old</i><span hidden title="Blue">ціна 170</span>', kept()],
    "one surcharge beside hidden words": ["+20 грн <i hidden>old</i><span hidden>опис</span>", kept(...surcharge)],
  };
  const expected = {};
  const seen = {};
  const check = async (label, piece, first, result) => {
    seen[label] = await drafted(piece, first);
    expected[label] = result;
  };
  for (const [name, order] of [["colour first", (piece) => piece], ["SKU first", turned]]) {
    const first = order(whole);
    await check(`${name}: the row whole`, null, first, clean());
    for (const [label, [sku, result]] of Object.entries(cells)) await check(`${name}: ${label}`, null, order(withSku(whole, sku)), result);
    for (const [label, [note, result]] of Object.entries(notes)) await check(`${name}: a note with ${label}`, null, order(withNote(whole, note)), result);

    // A copy of the card cut inside its table, behind the whole card that shows 817.
    for (const [label, sku] of [["letters of a currency", letters], ["hidden figures inside the code", inside]]) {
      await check(`${name}: a cut row with ${label} beside its colour`, cutAfter(withSku(copy, sku), `<td>${sku}</td>`), first, review());
      await check(`${name}: a cut SKU cell with ${label}, without its colour`, cutAfter(turned(withSku(copy, sku)), `<td>${sku}</td>`), first, kept());
    }
  }
  await check("the whole card alone again", null, whole, clean());
  assert.deepEqual(seen, expected);
});

test("procurement offers send the dealer no SKU where a hidden number runs on by any of its figures or into the currency shown after it or a price hint stands on letters of a word, and take one surcharge that ends in what the cell shows", { skip: SKIP_REASON }, async () => {
  const { whole, copy, withSku, withNote, turned, drafted, clean, review, kept } = await hoseDrafts("procurement-whole-numbers");
  const surcharge = ["variantRequired", "variant-price-required"];
  const fraction = "8<span hidden>ціна 170,5</span>17";
  const wordHint = 'ці<p hidden title="грн">на</p> 170';
  const signed = "<i hidden>old</i><span hidden>ціна +20</span> грн";
  const unit = "<span hidden>ціна 170</span> грн";
  const cells = {
    "a currency shown after a hidden price": [unit, review()],
    "a currency code shown after a hidden price beside letters": ["AB <span hidden>ціна 20</span> UAH", review()],
    "a percent sign shown after a hidden price beside the code": ["817 <span hidden>ціна 20</span>%", review()],
    "a percent sign shown after a hidden signed price beside the code": ["817 <span hidden>ціна +20</span>%", review(...surcharge)],
    "a hidden price with its currency beside the code": ["817 <span hidden>ціна 20 грн</span>", kept()],
    "a hidden price with a fraction inside the code": [fraction, review()],
    "the same with a point": ["8<span hidden>ціна 170.5</span>17", review()],
    "a hidden currency and a number with a fraction inside the code": ["8<span hidden>грн170,5</span>17", review()],
    "a hidden surcharge with a fraction inside the code": ["8<span hidden>доплата 20,5</span>17", review(...surcharge)],
    "a hidden currency and figures in two fragments inside the code": ["8<span hidden>грн1</span><i hidden>7</i>17", review()],
    "a hidden price and figures in two fragments inside the code": ["8<span hidden>ціна 1</span><i hidden>7</i>17", review()],
    "a hidden currency code and figures in two fragments inside the code": ["8<span hidden>UAH1</span><i hidden>7</i>17", review()],
    "a hidden price with a fraction and a line end of its own inside the code": ["8<span hidden>ціна 170,5<br></span>17", kept()],
    "a hidden price with a fraction before the code": ["<span hidden>ціна 170,5</span>817", kept()],
    "a hidden currency and figures in two fragments before the code": ["<span hidden>грн1</span><i hidden>7</i>817", kept()],
    "a hidden amount with a fraction and its currency inside the code": ["8<span hidden>170,5 грн</span>17", kept()],
    "hidden figures in two fragments beside no price mark": ["8<span hidden>1</span><i hidden>7</i>17", clean()],
    "a hint of a currency on the hidden end of a price word in a block": [wordHint, review()],
    "the same hint that stands for a picture": ['ці<p hidden alt="грн">на</p> 170', review()],
    "a hint of a currency on the hidden end of a price word": ['ці<span hidden title="грн">на</span> 170', review()],
    "a hint of a currency on the hidden end of a currency before the digits": ['гр<span hidden title="грн">н:</span>170', review()],
    "the same hint of a currency that stands for a picture": ['гр<span hidden alt="грн">н:</span>170', review()],
    "a hint that names no amount on the hidden end of a currency": ['гр<span hidden title="Blue">н:</span>55', clean("гр55")],
    "a hint of a price word on the hidden first letter of a currency": ['817 <span hidden title="ціна">г</span>рн', review()],
    "the same hint of a price word that stands for a picture": ['817 <span hidden alt="ціна">г</span>рн', review()],
    "a hint of an amount on the hidden first letter of a currency": ['817 <span hidden title="170 грн">г</span>рн', review()],
    "the same hint of an amount that stands for a picture": ['817 <span hidden alt="170 грн">г</span>рн', review()],
    "a hint of a currency on the hidden first letter of a currency": ['817 <span hidden title="грн">г</span>рн', review()],
    "a hint that names no amount on the hidden first letter of a currency": ['817 <span hidden title="Blue">г</span>рн', review()],
    "the hidden first letter of a currency": ["817 <span hidden>г</span>рн", review()],
    "a hint of an amount on a hidden sign beside the code": ['817<span hidden title="170 грн">x</span>', kept()],
  };
  const notes = {
    "a hidden signed price before its currency": ["<span hidden>ціна +20</span> грн", kept(...surcharge)],
    "a hidden signed price before a percent sign": ["<span hidden>ціна +20</span>%", kept(...surcharge)],
    "a hidden signed price before its currency beside a recommended price": ["<span hidden>ціна +20</span> грн, РРЦ 170", kept()],
    "a hidden signed price beside another hidden fragment before its currency": [signed, kept(...surcharge)],
    "the same beside an amount of its own": [`${signed} та 170 грн`, kept()],
    "a hidden signed price with a fraction under a hint that names no amount before its currency": ['<i hidden>old</i><span hidden title="Blue">ціна +20,50</span> грн', kept(...surcharge)],
    "the same fraction beside an amount of its own": ['<i hidden>old</i><span hidden title="Blue">ціна +20,50</span> грн та 170 грн', kept()],
    "a hidden signed price with its currency": ["<i hidden>old</i><span hidden>ціна +20 грн</span>", kept(...surcharge)],
    "the same currency beside an amount of its own": ["<i hidden>old</i><span hidden>ціна +20 грн</span> та 170 грн", kept()],
    "a hidden price of its own after a surcharge, before a currency": ["+20 грн <i hidden>old</i><span hidden>ціна 170</span> грн", kept()],
    "a hint of a currency on the hidden end of a currency before the digits": ['гр<span hidden title="грн">н:</span>170', kept()],
    "a hint that names no amount on the hidden end of a currency": ['гр<span hidden title="Blue">н:</span>170', clean()],
  };
  const expected = {};
  const seen = {};
  const check = async (label, piece, first, result) => {
    seen[label] = await drafted(piece, first);
    expected[label] = result;
  };
  for (const [name, order] of [["colour first", (piece) => piece], ["SKU first", turned]]) {
    const first = order(whole);
    await check(`${name}: the row whole`, null, first, clean());
    for (const [label, [sku, result]] of Object.entries(cells)) await check(`${name}: ${label}`, null, order(withSku(whole, sku)), result);
    for (const [label, [note, result]] of Object.entries(notes)) await check(`${name}: a note with ${label}`, null, order(withNote(whole, note)), result);

    // A copy of the card cut inside its table, behind the whole card that shows 817.
    for (const [label, sku] of [["a hidden price with a fraction inside the code", fraction], ["a hint of a currency on a price word", wordHint], ["a currency shown after a hidden price", unit]]) {
      await check(`${name}: a cut row with ${label} beside its colour`, cutAfter(withSku(copy, sku), `<td>${sku}</td>`), first, review());
      await check(`${name}: a cut SKU cell with ${label}, without its colour`, cutAfter(turned(withSku(copy, sku)), `<td>${sku}</td>`), first, kept());
    }
  }
  await check("the whole card alone again", null, whole, clean());
  assert.deepEqual(seen, expected);
});

test("procurement offers end a hidden price at the end of its line, keep a word that only begins like a currency, send the dealer no SKU where a currency shows in part or a price hint stands on its hidden letters, and take one surcharge whose fraction the cell shows", { skip: SKIP_REASON }, async () => {
  const { whole, copy, withSku, withNote, turned, drafted, clean, review, kept, after, draft } = await hoseDrafts("procurement-line-ends");
  const surcharge = ["variantRequired", "variant-price-required"];
  const ended = "8<div hidden>ціна 170</div><i hidden>7</i>17";
  const part = "<span hidden>ціна 170</span> гр<i hidden>н</i>";
  const hinted = '817 <span hidden title="ціна">гр</span><i hidden>н</i>';
  const word = "817<span hidden>old1</span>UAHtest";
  const fraction = "<i hidden>old</i><span hidden>ціна +20,</span>50 грн";
  const cells = {
    "a hidden price in a block of its own before hidden figures inside the code": [ended, kept()],
    "the same price in a line of its own": ["8<span hidden>ціна 170<br></span><i hidden>7</i>17", kept()],
    "the same price in a fragment inside the line": ["8<span hidden>ціна 170</span><i hidden>7</i>17", review()],
    "a currency shown in part after a hidden price": [part, review()],
    "a currency shown by its first letter after a hidden price": ["<span hidden>ціна 170</span> г<i hidden>рн</i>", review()],
    "a currency code shown in part after a hidden price": ["<span hidden>ціна 170</span> UA<i hidden>H</i>", review()],
    "a currency shown around a hidden letter after a hidden price": ["<span hidden>ціна 170</span> гр<i hidden>x</i>н", review()],
    "a hint of a price word on the hidden first letters of a currency": [hinted, review()],
    "the same hint that stands for a picture": ['817 <span hidden alt="ціна">гр</span><i hidden>н</i>', review()],
    "a hint of a price word on a hidden currency": ['817 <span hidden title="ціна">грн</span>', review()],
    "a hidden currency in two fragments after the code": ["817 <span hidden>гр</span><i hidden>н</i>", review()],
    "an amount that is hidden whole": ["817<span hidden>170 грн</span>", kept()],
  };
  const notes = {
    "a hidden signed price that ends in a fraction the cell shows": [fraction, kept(...surcharge)],
    "the same price with no fragment before it": ["<span hidden>ціна +20,</span>50 грн", kept(...surcharge)],
    "the same price beside an amount of its own": [`${fraction} та 170 грн`, kept()],
  };
  const expected = {};
  const seen = {};
  const check = async (label, piece, first, result) => {
    seen[label] = await drafted(piece, first);
    expected[label] = result;
  };
  for (const [name, order] of [["colour first", (piece) => piece], ["SKU first", turned]]) {
    const first = order(whole);
    await check(`${name}: the row whole`, null, first, clean());
    for (const [label, [sku, result]] of Object.entries(cells)) await check(`${name}: ${label}`, null, order(withSku(whole, sku)), result);
    for (const [label, [note, result]] of Object.entries(notes)) await check(`${name}: a note with ${label}`, null, order(withNote(whole, note)), result);

    // The word is sent whole: the card price stays in the sums and the dealer gets the code as the cell shows it.
    assert.deepEqual(await after(null, order(withSku(whole, word))), [13000, null, "card", "817UAHtest", "verified"], `${name}: ${word}`);
    const plan = await draft();
    assert.deepEqual([plan.dealerBlocks[0].items[0].sku, plan.lists[0].rows[0].offer.warnings, plan.totals.purchaseKop], ["817UAHtest", [], 30100], `${name}: ${word}`);

    // A copy of the card cut inside its table, behind the whole card that shows 817.
    for (const [label, sku, beside] of [
      ["a hidden price in a block of its own inside the code", ended, kept()],
      ["a currency shown in part after a hidden price", part, review()],
      ["a hint of a price word on the hidden first letters of a currency", hinted, review()],
    ]) {
      await check(`${name}: a cut row with ${label} beside its colour`, cutAfter(withSku(copy, sku), `<td>${sku}</td>`), first, beside);
      await check(`${name}: a cut SKU cell with ${label}, without its colour`, cutAfter(turned(withSku(copy, sku)), `<td>${sku}</td>`), first, kept());
    }
  }
  await check("the whole card alone again", null, whole, clean());
  assert.deepEqual(seen, expected);
});

test("procurement offers send the dealer no SKU where a hidden price leaves the last letters of its currency shown or its recommended price label holds a line, and keep a code whose word runs on past the letters of a currency", { skip: SKIP_REASON }, async () => {
  const { whole, copy, withSku, turned, drafted, clean, review, kept, after, draft } = await hoseDrafts("procurement-currency-ends");
  const part = "<span hidden>ціна 170 гр</span>н";
  const lined = "8<span hidden>Р<br>РЦ 170</span>17";
  const ended = "8<span hidden>РРЦ 170<br></span>17";
  const word = "817<span hidden>ціна 170</span>UA<i hidden>H</i>test";
  const plain = "817<span hidden>ціна 170</span>UAHtest";
  const keptAs = (sku) => kept().map((field, index) => (index < 2 ? field.map((value) => (value === "817" ? sku : value)) : field));
  const cells = {
    "the last letter of a currency shown after a hidden price": [part, review()],
    "the last letters of a currency shown after a hidden price": ["<span hidden>ціна 170 г</span>рн", review()],
    "the last letter of a currency code shown after a hidden price": ["<span hidden>ціна 170 UA</span>H", review()],
    "the first letters of a currency shown after a hidden price": ["<span hidden>ціна 170</span> гр<i hidden>н</i>", review()],
    "a hidden price with its whole currency before the code": ["<span hidden>ціна 170 грн</span>817", kept()],
    "the same currency in two hidden fragments": ["<span hidden>ціна 170 гр</span><i hidden>н</i>817", kept()],
    "a hidden recommended price with a line inside its label and figures that run on": [lined, review()],
    "the same price with no line": ["8<span hidden>РРЦ 170</span>17", review()],
    "the same price with a line after its figures": [ended, kept()],
    "a word of the code around a hidden letter that would end a currency": [word, keptAs("817UAtest")],
  };
  const expected = {};
  const seen = {};
  const check = async (label, piece, first, result) => {
    seen[label] = await drafted(piece, first);
    expected[label] = result;
  };
  for (const [name, order] of [["colour first", (piece) => piece], ["SKU first", turned]]) {
    const first = order(whole);
    await check(`${name}: the row whole`, null, first, clean());
    for (const [label, [sku, result]] of Object.entries(cells)) await check(`${name}: ${label}`, null, order(withSku(whole, sku)), result);

    // The word shown whole is sent as the cell shows it, beside a price that stays out of the sums.
    assert.deepEqual(await after(null, order(withSku(whole, plain))), [null, null, "unknown", "817UAHtest", "verified"], `${name}: ${plain}`);
    const plan = await draft();
    assert.deepEqual([plan.dealerBlocks[0].items[0].sku, plan.lists[0].rows[0].offer.warnings, plan.totals.purchaseKop], ["817UAHtest", [], null], `${name}: ${plain}`);

    // A copy of the card cut inside its table, behind the whole card that shows 817.
    for (const [label, sku, beside] of [
      ["the last letter of a currency shown after a hidden price", part, review()],
      ["a line inside the label of a hidden recommended price", lined, review()],
      ["a line after the figures of a hidden recommended price", ended, kept()],
    ]) {
      await check(`${name}: a cut row with ${label} beside its colour`, cutAfter(withSku(copy, sku), `<td>${sku}</td>`), first, beside);
      await check(`${name}: a cut SKU cell with ${label}, without its colour`, cutAfter(turned(withSku(copy, sku)), `<td>${sku}</td>`), first, kept());
    }
  }
  await check("the whole card alone again", null, whole, clean());
  assert.deepEqual(seen, expected);
});

const STORM_SITE = "https://www.stormhookah.com.ua";
const STORM_LISTING = `${STORM_SITE}/kaliany-uk?page=2`;
const swapOnce = (text, from, to) => {
  assert.ok(text.includes(from), `fixture contains ${from}`);
  return text.replace(from, to);
};
const stormPage = (card) => {
  let page = fixture("storm/product-in-stock.html").replaceAll(`${STORM_SITE}/kalian-storm-hookah-mini-dark-crystal-glass-82c-4583349258`, card.url);
  page = swapOnce(page, '"productID": "1217"', `"productID": "${card.externalId}"`);
  page = swapOnce(page, '"name": "Кальян Storm Hookah Mini DARK, Crystal Glass 82C"', `"name": ${JSON.stringify(card.name)}`);
  page = swapOnce(page, '"price": "2600"', `"price": "${card.price}"`);
  page = swapOnce(page, '<span class="us-price-actual" >₴2 600</span>', `<span class="us-price-actual" >₴${card.price}</span>`);
  return swapOnce(page, '"sku": "4583349258",', '"sku": "ST-07",');
};

// One Storm section crawled by the real supplier watch on saved pages, its card 1641 (1642 once `stock.renumbered`) linked
// to a product. Run options are those of the dealer above; `other` checks a section without the card, `holding` wraps what holds the run.
const liveStorm = async (name, { soldOut = false } = {}) => {
  const listing = fixture("storm/listing-last-page.html");
  const cards = stormAdapter.parseListing(listing, STORM_LISTING).items;
  const supplier = await strapi.documents(SUPPLIER_UID).create({
    data: { name: `Storm ${name}`, baseUrl: `${STORM_SITE}/`, adapter: "stormhookah", enabled: true, mode: "apply", priority: 20 },
  });
  const watch = await strapi.documents(SUPPLIER_WATCH_UID).create({ data: { supplier: supplier.documentId, title: "Кальяни", listingUrl: STORM_LISTING } });
  const otherListing = STORM_LISTING.replace("kaliany", "aksesuary");
  const card1641 = /<div class="product-layout product-grid col-sm-4" data-pid="1641">[\s\S]*?(?=<div class="product-layout product-grid col-sm-4" data-pid="1640">)/;
  assert.match(listing, card1641);
  let otherWatch = null;
  const addSection = async () => {
    otherWatch = await strapi.documents(SUPPLIER_WATCH_UID).create({ data: { supplier: supplier.documentId, title: "Аксесуари", listingUrl: otherListing } });
  };
  const stock = { soldOut, renumbered: false };
  const onSite = (text) => (stock.renumbered ? text.replaceAll("1641", "1642") : text);
  const time = { clock: Date.parse("2026-12-20T03:00:00.000Z") };
  const tick = () => {
    time.clock += 1000;
    return new Date(time.clock);
  };
  const run = ({ within = null, atFirstFetch = null, duringDealerRead = null, startAt = null, skew = null, targeted = false, other = false, holding = (ownership) => ownership } = {}) => {
    time.clock = startAt === null ? time.clock + DAY : Date.parse(startAt) - 1000;
    const crawlClock = skewedClock(time, tick, skew);
    const watchDocumentIds = other ? [otherWatch.documentId] : targeted ? [watch.documentId] : null;
    let observe = atFirstFetch;
    let edit = duringDealerRead;
    const fetchText = async (url) => {
      const pending = observe;
      observe = null;
      await pending?.();
      if (url === STORM_LISTING) return { url, status: 200, text: onSite(listing) };
      if (url === otherListing) return { url, status: 200, text: listing.replace(card1641, "") };
      const card = cards.find((entry) => entry.url === url);
      if (!card) throw new HttpError("HTTP 404", { url, status: 404 });
      const page = onSite(stormPage(card));
      return { url, status: 200, text: stock.soldOut ? swapOnce(page, "https://schema.org/InStock", "https://schema.org/OutOfStock") : page };
    };
    const sessionFetchText = async (url, options = {}) => {
      if (options.form) return { url: `${STORM_SITE}/index.php?route=account/account`, status: 200, text: fixture("storm/dealer-account.html") };
      const pending = edit;
      edit = null;
      await pending?.();
      return { url, status: 200, text: onSite(fixture("storm/dealer-listing-last-page.html")) };
    };
    const env = { STORM_DEALER_EMAIL: "dealer@example.com", STORM_DEALER_PASSWORD: "secret-pass" };
    if (within) {
      const startedAt = tick();
      const crawlHeld = (ownership) => () =>
        crawlSupplier({ strapi, supplier: supplier.documentId, watchDocumentIds, now: crawlClock(1), ownership: holding(ownership), supplierRunAt: startedAt, fetchText, sessionFetchText, env });
      return withSupplierLock({ strapi, supplier, startedAt }, (ownership) => within(crawlHeld(ownership), startedAt));
    }
    const deps = { fetchText, sessionFetchText, env, refresh: async () => ({ ok: true }) };
    return runSupplier({ strapi, supplier: supplier.documentId, now: crawlClock(2), watchDocumentIds, deps });
  };
  const firstRun = await run();
  assert.equal(firstRun.status, "ok", JSON.stringify(firstRun.reason));
  const card = await strapi.db.query(SUPPLIER_ITEM_UID).findOne({ where: { supplier: { documentId: supplier.documentId }, externalId: "1641" } });
  const product = await createProduct();
  await link(product, card);
  const saved = await insertOrder([lineOf(product)]);
  const stored = () => strapi.db.query(SUPPLIER_ITEM_UID).findOne({ where: { id: card.id } });
  const update = (data) => strapi.documents(SUPPLIER_ITEM_UID).update({ documentId: card.documentId, data });
  const supplierRow = () => strapi.db.query(SUPPLIER_UID).findOne({ where: { id: supplier.id } });
  const read = async () => {
    const result = await resolve(saved, new Date(time.clock + 1000));
    const entry = manualOf(result, product);
    if (entry) return [entry.reason, entry.candidates.map((c) => [c.reason, c.detail])];
    const offer = offerOf(result, product);
    return [offer.currentCostKop, offer.previousCostKop, offer.model];
  };
  // What the draft of the order would buy at the dealer right now: the purchase sum and the codes of the dealer copy.
  const draft = async () => {
    const [{ primary }] = (await prepareSupplierOrder(strapi, { orderId: saved.id }, new Date(time.clock + 1000))).orders;
    return primary === null ? null : [primary.totals.purchaseKop, primary.dealerBlocks.flatMap((block) => block.items.map((item) => item.model))];
  };
  return { supplier, card, run, stored, update, supplierRow, read, draft, stock, addSection };
};

// A card from before the checks were kept: it has none, and its supplier has stored no full-run ID yet.
const withoutCheck = async (card, supplier) => {
  await strapi.db.query(SUPPLIER_ITEM_UID).update({ where: { id: card.id }, data: { dealerEvidence: null } });
  await strapi.db.query(SUPPLIER_UID).update({ where: { id: supplier.id }, data: { dealerFullRunId: null } });
};

test("procurement offers take no stock that only unconfirmed checks of a Storm card have seen, however often its check is written again", { skip: SKIP_REASON }, async (t) => {
  const out = ["no-eligible-source", [["out", "supplier-out-of-stock"]]];
  const failed = ["no-eligible-source", [["unknown", "run-failed"]]];
  const unfinished = ["no-eligible-source", [["unknown", "run-unfinished"]]];
  const renumbered = ["no-eligible-source", [["unknown", "identity-unconfirmed"]]];
  const good = [483000, null, "ST-07"];
  // A price nobody confirmed and no code: the card is bought on the stock an earlier check confirmed.
  const unpriced = [null, 483000, null];
  const blockedAfter = async (crawl) => ({ ...(await crawl()), status: "blocked" });
  // The run loses its storage right after the first write that replaces the check `prior` of the card: nothing stamps the card.
  const cutAfterCheck = (stored, prior, seen) => {
    const cut = { done: false };
    const holding = (ownership) => ({
      ...ownership,
      write: async (work) => {
        if (cut.done) throw new Error("storage lost");
        const result = await ownership.write(work);
        if (((await stored()).dealerEvidence?.runAt ?? null) !== prior) {
          cut.done = true;
          await seen();
        }
        return result;
      },
    });
    return { cut, holding };
  };
  const stampsOf = (item) => [item.inStock, item.lastSeenAt, item.lastPageAt, item.dealerEvidence?.runStatus ?? null];
  // A targeted check of the unchanged card that is cut before the card is stamped, read while it runs and after it.
  const cutRetry = async ({ run, stored, read, draft }, skew) => {
    const before = await stored();
    let during = null;
    const priorRunAt = before.dealerEvidence?.runAt ?? null;
    const { cut, holding } = cutAfterCheck(stored, priorRunAt, async () => {
      during = [await read(), await draft()];
    });
    const retry = await run({ targeted: true, skew, holding, within: (crawl) => crawl() });
    assert.deepEqual([retry.value.status, cut.done], ["failed", true]);
    const after = await stored();
    assert.notEqual(after.dealerEvidence.runAt, priorRunAt, "the check of the card was written again");
    assert.deepEqual(stampsOf(after), [...stampsOf(before).slice(0, 3), null], "and nothing else on the card was");
    return during;
  };

  for (const [index, skew] of [-1, 0, 1].entries()) {
    await t.test(`stock a blocked check found stays out through cut retries of a crawl that starts ${skew} ms after its run`, async () => {
      const storm = await liveStorm(`procurement-retry-${index}`, { soldOut: true });
      const { run, stored, read, draft, stock, addSection } = storm;
      await addSection();
      assert.equal((await stored()).inStock, false);
      assert.deepEqual([await read(), await draft()], [out, null]);

      stock.soldOut = false;
      const blocked = await run({ targeted: true, skew, within: blockedAfter });
      assert.deepEqual([blocked.locked, blocked.value.status], [true, "blocked"]);
      assert.deepEqual([(await stored()).inStock, (await stored()).dealerEvidence.runStatus ?? null], [true, null]);
      assert.deepEqual([await read(), await draft()], [failed, null]);

      for (const attempt of [1, 2, 3]) {
        assert.deepEqual(await cutRetry(storm, skew), [unfinished, null], `while retry ${attempt} runs`);
        assert.deepEqual([await read(), await draft()], [failed, null], `after retry ${attempt}`);
      }

      const otherSection = await run({ other: true, skew });
      assert.equal(otherSection.status, "ok", JSON.stringify(otherSection.reason));
      assert.equal((await stored()).dealerEvidence.runStatus ?? null, null);
      assert.deepEqual([await read(), await draft()], [failed, null], "a successful check of another section confirms nothing here");

      const again = await run({ targeted: true, skew });
      assert.equal(again.status, "ok", JSON.stringify(again.reason));
      assert.deepEqual([await read(), await draft()], [good, [483000, ["ST-07"]]], "a check its run confirmed brings the stock, the price and the code");
    });

    await t.test(`stock a confirmed check found stays through cut retries of a crawl that starts ${skew} ms after its run`, async () => {
      const storm = await liveStorm(`procurement-prior-${index}`);
      const { run, stored, read, draft, addSection } = storm;
      await addSection();
      assert.deepEqual([await read(), await draft()], [good, [483000, ["ST-07"]]]);
      const confirmed = await run({ targeted: true, skew });
      assert.equal(confirmed.status, "ok", JSON.stringify(confirmed.reason));
      assert.deepEqual(await read(), good);

      for (const attempt of [1, 2, 3]) {
        const during = await cutRetry(storm, skew);
        assert.deepEqual(during[0], unpriced, `while retry ${attempt} runs`);
        assert.deepEqual(await read(), unpriced, `after retry ${attempt}: neither the old price nor the old code is used`);
        assert.deepEqual([during[1], await draft()], [[null, [null]], [null, [null]]], `retry ${attempt}`);
      }

      const otherSection = await run({ other: true, skew });
      assert.equal(otherSection.status, "ok", JSON.stringify(otherSection.reason));
      assert.deepEqual(await read(), unpriced);

      const again = await run({ targeted: true, skew });
      assert.equal(again.status, "ok", JSON.stringify(again.reason));
      assert.deepEqual([await read(), await draft()], [good, [483000, ["ST-07"]]]);
    });

    await t.test(`stock a blocked check found under the card's old number stays out through cut retries of a crawl that starts ${skew} ms after its run`, async () => {
      const storm = await liveStorm(`procurement-retry-renumbered-${index}`, { soldOut: true });
      const { supplier, card, run, stored, update, read, draft, stock, addSection } = storm;
      await addSection();
      await withoutCheck(card, supplier);
      assert.deepEqual([await read(), await draft()], [out, null]);

      stock.soldOut = false;
      const blocked = await run({ targeted: true, skew, within: blockedAfter });
      assert.deepEqual([blocked.value.status, (await stored()).inStock], ["blocked", true]);
      assert.deepEqual([await read(), await draft()], [failed, null]);

      stock.renumbered = true;
      await update({ externalId: "1642" });
      assert.deepEqual([await read(), await draft()], [renumbered, null]);

      for (const attempt of [1, 2]) {
        assert.deepEqual(await cutRetry(storm, skew), [unfinished, null], `while retry ${attempt} runs`);
        const check = (await stored()).dealerEvidence;
        assert.deepEqual([check.externalId, check.runStatus ?? null, check.fullRunId ?? null], ["1642", null, null], "the check names the new number and no run confirmed it");
        assert.deepEqual([await read(), await draft()], [failed, null], `after retry ${attempt}`);
      }

      const otherSection = await run({ other: true, skew });
      assert.equal(otherSection.status, "ok", JSON.stringify(otherSection.reason));
      assert.deepEqual([await read(), await draft()], [failed, null], "a successful check of another section confirms nothing here");

      const again = await run({ targeted: true, skew });
      assert.equal(again.status, "ok", JSON.stringify(again.reason));
      assert.deepEqual([await read(), await draft()], [good, [483000, ["ST-07"]]], "a check its run confirmed under the new number brings the card back");
    });
  }

  await t.test("a card from before the checks were kept stays on its stored stock through a cut retry", async () => {
    const storm = await liveStorm("procurement-retry-legacy");
    const { supplier, card, run, read, draft } = storm;
    assert.equal((await run({ targeted: true })).status, "ok");
    await withoutCheck(card, supplier);
    assert.deepEqual(await read(), unpriced);
    assert.deepEqual(await cutRetry(storm, null), [unpriced, [null, [null]]]);
    assert.deepEqual([await read(), await draft()], [unpriced, [null, [null]]]);
  });

  await t.test("a check that failed after it stamped the card keeps the card out through a cut retry", async () => {
    const storm = await liveStorm("procurement-retry-stamped");
    const { run, read } = storm;
    assert.deepEqual(await read(), good);
    const blocked = await run({ targeted: true, within: blockedAfter });
    assert.equal(blocked.value.status, "blocked");
    assert.deepEqual(await read(), failed);
    assert.deepEqual((await cutRetry(storm, null))[0], unfinished);
    assert.deepEqual(await read(), failed, "a retry that stamped nothing lifts no refusal of the check before it");
    assert.equal((await run({ targeted: true })).status, "ok");
    assert.deepEqual(await read(), good);
  });
});

test("procurement offers keep a card its own confirmed check stamped, whatever a check of another section that starts beside it comes to", { skip: SKIP_REASON }, async (t) => {
  const good = [483000, null, "ST-07"];
  const bought = [483000, ["ST-07"]];
  for (const shift of [-1, 0, 1]) {
    await t.test(`another section checked by runs that start ${shift} ms after the check of the card`, async () => {
      const { run, stored, read, draft, addSection } = await liveStorm(`procurement-beside-${shift}`);
      await addSection();
      const confirmed = await run({ targeted: true });
      assert.equal(confirmed.status, "ok", JSON.stringify(confirmed.reason));
      const check = (await stored()).dealerEvidence;
      assert.deepEqual([check.runStatus, typeof check.fullRunId], ["ok", "string"]);
      assert.deepEqual([await read(), await draft()], [good, bought]);

      const startAt = new Date(Date.parse(check.runAt) + shift).toISOString();
      for (const status of ["blocked", "ok"]) {
        let during = null;
        const beside = await run({
          other: true,
          startAt,
          within: async (crawl, startedAt) => {
            assert.equal(startedAt.toISOString(), startAt);
            during = [await read(), await draft()];
            return { ...(await crawl()), status };
          },
        });
        assert.deepEqual([beside.locked, beside.value.status], [true, status]);
        assert.deepEqual((await stored()).dealerEvidence, check, "the other section wrote nothing to the card");
        assert.deepEqual(during, [good, bought], `while a check of the other section that ends ${status} runs`);
        assert.deepEqual([await read(), await draft()], [good, bought], `after a check of the other section ended ${status}`);
      }
    });
  }
});

test("procurement offers take no card whose check names another supplier or card", { skip: SKIP_REASON }, async (t) => {
  const unconfirmed = ["no-eligible-source", [["unknown", "identity-unconfirmed"]]];
  const failedRun = ["no-eligible-source", [["unknown", "run-failed"]]];
  const failAfterWrites = async (crawl) => {
    assert.equal((await crawl()).status, "ok");
    throw new Error("failed after the card write");
  };
  // A full run, then card A moves to another fresh dealer while a run of its section writes it and fails.
  const movedDuringFailedRun = async (name, { unchecked = false, movedBack = false } = {}) => {
    const { supplier, watches, sections, cards, dealer, run, itemOf, supplierRow, order } = await liveDealer(name);
    const [sectionA, sectionB] = watches.map((watch) => [watch.documentId]);
    dealer.set(sections[0], dealerSection(cards[0], 130, "817"));
    dealer.set(sections[1], dealerSection(cards[1], 171, "B-01"));
    const fullRun = await run();
    assert.equal(fullRun.status, "ok", JSON.stringify(fullRun.reason));
    const read = await order();
    const goodB = [17100, null, "card", "B-01", "verified"];
    assert.deepEqual(await read(), [[13000, null, "card", "817", "verified"], goodB]);

    const card = await itemOf("10253");
    const other = await createSupplier("kalyanchik-opt", { lastFullRunAt: new Date(fullRun.startedAt), lastRunAt: new Date(fullRun.startedAt) });
    const moveTo = (target) => strapi.documents(SUPPLIER_ITEM_UID).update({ documentId: card.documentId, data: { supplier: target.documentId } });
    if (unchecked) await withoutCheck(card, supplier);
    dealer.set(sections[0], dealerSection(cards[0], 120, "00817-B"));
    await assert.rejects(
      run({ watchDocumentIds: sectionA, atFirstFetch: () => moveTo(other), within: failAfterWrites }),
      /failed after the card write/
    );
    const written = await strapi.db.query(SUPPLIER_ITEM_UID).findOne({ where: { id: card.id }, populate: { supplier: { select: ["documentId"] } } });
    assert.deepEqual(
      [written.supplier.documentId, Number(written.costPrice), new Date(written.lastSeenAt) > new Date(card.lastSeenAt)],
      [other.documentId, 120, true],
      "the failed run wrote the card that had just moved"
    );
    if (movedBack) await moveTo(supplier);
    const expected = movedBack ? failedRun : unconfirmed;
    assert.deepEqual(await read(), [expected, goodB]);

    let whileNextRuns = null;
    const next = await run({
      watchDocumentIds: sectionB,
      atFirstFetch: async () => {
        assert.equal((await supplierRow()).lastRunStatus, "running");
        whileNextRuns = await read();
      },
    });
    assert.equal(next.status, "ok", JSON.stringify(next.reason));
    assert.deepEqual(whileNextRuns, [expected, goodB], "the start of another run revives nothing");
    assert.deepEqual(await read(), [expected, goodB], "nor does its good end");
    return { run, read, sectionA, goodB };
  };

  await t.test("a card moved to another dealer while a failing run wrote it", () => movedDuringFailedRun("procurement-moved"));

  await t.test("a moved card that never had a check", () => movedDuringFailedRun("procurement-moved-unchecked", { unchecked: true }));

  await t.test("a card moved back keeps the failed visit, not its earlier check", async () => {
    const { run, read, sectionA, goodB } = await movedDuringFailedRun("procurement-moved-back", { movedBack: true });
    const again = await run({ watchDocumentIds: sectionA });
    assert.equal(again.status, "ok", JSON.stringify(again.reason));
    assert.deepEqual(await read(), [[12000, null, "card", "00817-B", "verified"], goodB], "a good run of its own supplier makes it usable again");
  });

  // A full run, then the card gets another number while a run writes it and fails.
  const renumberedDuringFailedRun = async (name, { unchecked = false } = {}) => {
    const { supplier, card, run, stored, update, supplierRow, read } = await liveStorm(name);
    assert.deepEqual(await read(), [483000, null, "ST-07"]);
    if (unchecked) await withoutCheck(card, supplier);
    await assert.rejects(
      run({ duringDealerRead: () => update({ externalId: "1641-renumbered" }), within: failAfterWrites }),
      /failed after the card write/
    );
    const written = await stored();
    assert.deepEqual(
      [written.externalId, written.inStock, new Date(written.lastSeenAt) > new Date(card.lastSeenAt)],
      ["1641-renumbered", true, true],
      "the failed run wrote the card under the number it no longer has"
    );
    assert.deepEqual(await read(), unconfirmed);

    let whileNextRuns = null;
    const next = await run({
      atFirstFetch: async () => {
        assert.equal((await supplierRow()).lastRunStatus, "running");
        whileNextRuns = await read();
      },
    });
    assert.equal(next.status, "ok", JSON.stringify(next.reason));
    assert.deepEqual(whileNextRuns, unconfirmed, "the start of another run revives nothing");
    assert.equal((await read())[0], "no-eligible-source", "a run that did not see the card under its new number confirms nothing");
  };

  // A full run, then a Kalyanchik card gets another number while a run of its section reads it and fails.
  const renumberedDealerCard = async (name, { unchecked = false } = {}) => {
    const { supplier, watches, sections, cards, dealer, run, itemOf, supplierRow, order } = await liveDealer(name);
    const [sectionA, sectionB] = watches.map((watch) => [watch.documentId]);
    dealer.set(sections[0], dealerSection(cards[0], 130, "817"));
    dealer.set(sections[1], dealerSection(cards[1], 171, "B-01"));
    const fullRun = await run();
    assert.equal(fullRun.status, "ok", JSON.stringify(fullRun.reason));
    const read = await order();
    const goodB = [17100, null, "card", "B-01", "verified"];
    const checkedA = [13000, null, "card", "817", "verified"];
    const uncheckedA = [null, 13000, "unknown", null, "review"];
    assert.deepEqual(await read(), [checkedA, goodB]);

    const card = await itemOf("10253");
    const stored = () => strapi.db.query(SUPPLIER_ITEM_UID).findOne({ where: { id: card.id } });
    const renumber = (externalId) => strapi.documents(SUPPLIER_ITEM_UID).update({ documentId: card.documentId, data: { externalId } });
    if (unchecked) {
      await withoutCheck(card, supplier);
      assert.deepEqual(await read(), [uncheckedA, goodB], "a card from before the checks keeps its stock and its earlier price");
    }
    dealer.set(sections[0], dealerSection(cards[0], 120, "00817-B"));
    await assert.rejects(
      run({ watchDocumentIds: sectionA, atFirstFetch: () => renumber("10255"), within: failAfterWrites }),
      /failed after the card write/
    );
    const renumbered = await stored();
    assert.deepEqual(
      [renumbered.externalId, renumbered.inStock, Number(renumbered.costPrice), new Date(renumbered.lastSeenAt).getTime()],
      ["10255", true, 130, new Date(card.lastSeenAt).getTime()],
      "the run wrote nothing it read for the old number to the card"
    );
    assert.deepEqual(await read(), [unconfirmed, goodB], "the stock read for the old number is not the stock of the new one");

    let whileNextRuns = null;
    const next = await run({
      watchDocumentIds: sectionB,
      atFirstFetch: async () => {
        assert.equal((await supplierRow()).lastRunStatus, "running");
        whileNextRuns = await read();
      },
    });
    assert.equal(next.status, "ok", JSON.stringify(next.reason));
    assert.deepEqual(whileNextRuns, [unconfirmed, goodB], "the start of another run revives nothing");
    assert.deepEqual(await read(), [unconfirmed, goodB], "nor does its good end");

    await renumber("10254-other");
    assert.deepEqual(await read(), [unconfirmed, goodB], "nor does yet another number");
    await renumber("10253");
    assert.deepEqual(
      await read(),
      [unchecked ? uncheckedA : checkedA, goodB],
      "back under its own number the card is what the full run left, with nothing of the failed run"
    );
  };

  await t.test("a Kalyanchik card renumbered while a failing run read it", () => renumberedDealerCard("procurement-renumbered-dealer"));

  await t.test("a renumbered Kalyanchik card that never had a check", () => renumberedDealerCard("procurement-renumbered-dealer-unchecked", { unchecked: true }));

  await t.test("a Storm card renumbered while a failing run wrote it", () => renumberedDuringFailedRun("procurement-renumbered"));

  await t.test("a renumbered Storm card that never had a check", () => renumberedDuringFailedRun("procurement-renumbered-unchecked", { unchecked: true }));
});

test("procurement offers add up one card and variant across assigned groups", () => {
  const offer = (fields) => ({ source: "kalyanchik", itemId: "card-1", model: "H-20", option: "Синій", colorSku: null, skuStatus: "review", ...fields });
  const group = (key, quantity, positions) => ({ key, quantity, lines: positions.map((position) => ({ position })) });
  const demand = sourceDemand([
    { group: group("a", 1, [3]), offer: offer({}) },
    { group: group("b", 1, [1]), offer: offer({ option: " синій" }) },
    { group: group("c", 1, [2]), offer: offer({ option: "Червоний" }) },
    { group: group("d", 1, [4]), offer: offer({ itemId: "card-2", option: null, skuStatus: null }) },
    { group: group("e", 1, [5]), offer: offer({ itemId: "card-3", option: null, skuStatus: null }) },
    { group: group("f", 3, [6]), offer: { source: "own", itemId: null, option: null, colorSku: null } },
    { group: group("g", 1, [7]), offer: { source: "own", itemId: null, option: null, colorSku: null } },
  ]);

  assert.deepEqual(
    demand.map((entry) => [entry.source, entry.itemId, entry.option, entry.quantity, entry.positions, entry.warnings]),
    [
      ["kalyanchik", "card-1", "Синій", 2, [1, 3], ["check-quantity"]],
      ["kalyanchik", "card-1", "Червоний", 1, [2], []],
      ["kalyanchik", "card-2", null, 1, [4], []],
      ["kalyanchik", "card-3", null, 1, [5], []],
      ["own", null, null, 3, [6], []],
      ["own", null, null, 1, [7], []],
    ],
    "cards without a SKU are never merged with each other"
  );
  assert.deepEqual(Object.keys(demand[0]).sort(), ["colorSku", "itemId", "itemIds", "model", "option", "positions", "quantity", "source", "warnings"]);
  assert.deepEqual(demand.map((entry) => entry.itemIds), [["card-1"], ["card-1"], ["card-2"], ["card-3"], [], []]);
});

test("procurement offers add up one verified SKU and variant across the cards of a source", () => {
  const group = (key, quantity, positions) => ({ key, quantity, lines: positions.map((position) => ({ position })) });
  const colour = (itemId, fields = {}) => ({
    source: "kalyanchik",
    itemId,
    model: "H-20",
    option: "Синій",
    colorSku: "00817-B",
    skuStatus: "verified",
    ...fields,
  });
  const storm = (itemId, model) => ({ source: "storm", itemId, model, option: null, colorSku: null, skuStatus: null });
  const demand = sourceDemand([
    { group: group("a", 1, [1]), offer: colour("i1") },
    { group: group("b", 1, [2]), offer: colour("i2", { option: " синій " }) },
    { group: group("c", 1, [3]), offer: colour("i3", { option: "Червоний" }) },
    { group: group("d", 1, [4]), offer: colour("i4", { colorSku: "817" }) },
    { group: group("e", 1, [5]), offer: colour("i5", { colorSku: null, skuStatus: "missing" }) },
    { group: group("f", 1, [6]), offer: colour("i6", { colorSku: null, skuStatus: "missing" }) },
    { group: group("g", 1, [7]), offer: colour("i7", { skuStatus: "review" }) },
    { group: group("h", 1, [8]), offer: colour("i8", { colorSku: "", skuStatus: "verified" }) },
    { group: group("i", 1, [9]), offer: colour("i9", { source: "storm" }) },
    { group: group("j", 1, [10]), offer: storm("s1", "ST-40") },
    { group: group("k", 2, [12, 11]), offer: storm("s2", "ST-40") },
    { group: group("l", 1, [13]), offer: storm("s3", "ST-41") },
    { group: group("m", 1, [14]), offer: storm("s4", null) },
    { group: group("n", 1, [15]), offer: storm("s5", null) },
    { group: group("o", 1, [16]), offer: colour("i10", { model: "ST-40", option: null, colorSku: null, skuStatus: null }) },
    { group: group("p", 1, [17]), offer: colour("i11", { model: "ST-40", option: null, colorSku: null, skuStatus: null }) },
  ]);

  assert.deepEqual(
    demand.map((entry) => [entry.source, entry.itemIds, entry.model, entry.option, entry.colorSku, entry.quantity, entry.positions, entry.warnings]),
    [
      ["kalyanchik", ["i1", "i2"], "H-20", "Синій", "00817-B", 2, [1, 2], ["check-quantity"]],
      ["kalyanchik", ["i3"], "H-20", "Червоний", "00817-B", 1, [3], []],
      ["kalyanchik", ["i4"], "H-20", "Синій", "817", 1, [4], []],
      ["kalyanchik", ["i5"], "H-20", "Синій", null, 1, [5], []],
      ["kalyanchik", ["i6"], "H-20", "Синій", null, 1, [6], []],
      ["kalyanchik", ["i7"], "H-20", "Синій", "00817-B", 1, [7], []],
      ["kalyanchik", ["i8"], "H-20", "Синій", "", 1, [8], []],
      ["storm", ["i9"], "H-20", "Синій", "00817-B", 1, [9], []],
      ["storm", ["s1", "s2"], "ST-40", null, null, 3, [10, 11, 12], ["check-quantity"]],
      ["storm", ["s3"], "ST-41", null, null, 1, [13], []],
      ["storm", ["s4"], null, null, null, 1, [14], []],
      ["storm", ["s5"], null, null, null, 1, [15], []],
      ["kalyanchik", ["i10"], "ST-40", null, null, 1, [16], []],
      ["kalyanchik", ["i11"], "ST-40", null, null, 1, [17], []],
    ],
    "only a verified colour SKU of one variant, or one current Storm code, joins two cards of a source"
  );
  assert.deepEqual(demand.map((entry) => entry.itemId), ["i1", "i3", "i4", "i5", "i6", "i7", "i8", "i9", "s1", "s3", "s4", "s5", "i10", "i11"]);
});
