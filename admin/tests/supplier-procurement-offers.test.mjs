import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";

import { CONFIRMED, createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { loadOrders } = require("../src/supplier-procurement/orders.js");
const { readSnapshot } = require("../src/supplier-procurement/snapshot.js");
const { READ_FIELDS, loadCatalog } = require("../src/supplier-procurement/catalog.js");
const { resolveOffers, sourceDemand } = require("../src/supplier-procurement/offers.js");
const { runSupplier } = require("../src/supplier-watch/run.js");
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
        [2, "identity-conflict", null, 0],
        [3, "identity-conflict", null, 0],
        [4, "identity-conflict", null, 0],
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
        candidates: [],
        referenceOffers: [],
      }
    );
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
    const cases = {
      gone: await linked(kalyanchik, { state: "gone", stateBeforeGone: "linked" }),
      stale: await linked(kalyanchik, { lastSeenAt: new Date(FULL.getTime() - DAY), lastPageAt: new Date(FULL.getTime() - DAY) }),
      soldOut: await linked(kalyanchik, { inStock: false }),
      noStockData: await linked(kalyanchik, { inStock: null }),
      pageError: await linked(kalyanchik, { lastPageError: { at: SEEN.toISOString(), status: 500 } }),
      pageNotRead: await linked(kalyanchik, { lastPageAt: new Date(FULL.getTime() - DAY) }),
      ignored: await linked(kalyanchik, { state: "ignored", ignoredBy: "person" }),
      unlistedColour: await linked(kalyanchik, { options: hoseOptions }, "Зелений"),
      colourNotLinked: await linked(kalyanchik, { options: hoseOptions }),
      choiceWithoutOptions: await linked(kalyanchik, { evidence: { priceScope: "card" } }),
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
      ignored: ["no-eligible-source", "item-ignored", null],
      unlistedColour: ["no-eligible-source", "out", "option-not-listed"],
      colourNotLinked: ["no-eligible-source", "variant-required", null],
      choiceWithoutOptions: ["no-eligible-source", "variant-required", null],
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
      },
    ]);
  });

  await t.test("dealer prices count only from a finished check of that card and field", async () => {
    const partial = await createSupplier("kalyanchik-opt", { lastFullRunStatus: "partial", lastRunStatus: "partial" });
    const targeted = { lastRunAt: TARGETED, lastRunStatus: "ok" };
    const touched = { lastSeenAt: TARGETED_SEEN, lastPageAt: TARGETED_SEEN };
    const targetedEvidence = { runAt: TARGETED.toISOString(), priceCheckedAt: TARGETED_READ };
    const sections = await createSupplier("kalyanchik-opt", { lastRunAt: LATER, lastRunStatus: "ok" });
    const running = await createSupplier("kalyanchik-opt", { lastRunAt: TARGETED, lastRunStatus: "running" });
    const failed = await createSupplier("kalyanchik-opt", { lastRunAt: TARGETED, lastRunStatus: "failed" });
    const blocked = await createSupplier("kalyanchik-opt", { lastRunAt: TARGETED, lastRunStatus: "blocked" });
    const other = await createSupplier("kalyanchik-opt");
    const current = {
      confirmed: await linked(kalyanchik),
      targetedCheck: await linked(await createSupplier("kalyanchik-opt", targeted), { ...touched, evidence: targetedEvidence }),
      earlierSection: await linked(sections, { ...touched, evidence: targetedEvidence }),
      laterSection: await linked(sections, {
        lastSeenAt: new Date(LATER.getTime() + 1000),
        lastPageAt: new Date(LATER.getTime() + 1000),
        evidence: { runAt: LATER.toISOString(), priceCheckedAt: new Date(LATER.getTime() + 2000).toISOString() },
      }),
      untouchedSection: await linked(sections),
      partialRead: await linked(partial),
      besideRunning: await linked(running),
      besideFailed: await linked(failed),
      besideBlocked: await linked(blocked),
    };
    const historical = {
      skipped: await linked(kalyanchik, { evidence: { priceCheckedAt: null, checkedCostKop: null, priceScope: "unknown" } }),
      beforeFullRun: await linked(kalyanchik, { evidence: { runAt: new Date(FULL.getTime() - DAY).toISOString(), priceCheckedAt: new Date(FULL.getTime() - DAY + 2000).toISOString() } }),
      readBeforeRun: await linked(kalyanchik, { evidence: { priceCheckedAt: new Date(FULL.getTime() - 1).toISOString() } }),
      edited: await linked(kalyanchik, { costPrice: 120, evidence: { checkedCostKop: 13000 } }),
      otherSupplier: await linked(kalyanchik, { evidence: { supplierDocumentId: other.documentId } }),
      otherAdapter: await linked(kalyanchik, { evidence: { adapter: "stormhookah" } }),
      otherCard: await linked(kalyanchik, { evidence: { externalId: "1" } }),
      noEvidence: await linked(kalyanchik, { evidence: null }),
      partialUnpriced: await linked(partial, { evidence: { priceCheckedAt: null, checkedCostKop: null, priceScope: "unknown" } }),
      afterLatestRun: await linked(kalyanchik, { evidence: { runAt: TARGETED.toISOString(), priceCheckedAt: TARGETED_READ } }),
      writtenByRunning: await linked(running, { evidence: targetedEvidence }),
      writtenByFailed: await linked(failed, { evidence: targetedEvidence }),
      writtenByBlocked: await linked(blocked, { evidence: targetedEvidence }),
    };
    const unfinished = {
      running: await linked(running, { ...touched, evidence: targetedEvidence }),
      failed: await linked(failed, { ...touched, evidence: targetedEvidence }),
      blocked: await linked(blocked, { ...touched, evidence: targetedEvidence }),
      partialNotRead: await linked(partial, { lastSeenAt: new Date(FULL.getTime() - DAY), lastPageAt: new Date(FULL.getTime() - DAY) }),
    };
    const all = [...Object.values(current), ...Object.values(historical), ...Object.values(unfinished)];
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
      besideRunning: [13000, null, READ, "variant"],
      besideFailed: [13000, null, READ, "variant"],
      besideBlocked: [13000, null, READ, "variant"],
    });
    assert.deepEqual(prices(historical), {
      skipped: [null, 13000, null, "unknown"],
      beforeFullRun: [null, 13000, null, "unknown"],
      readBeforeRun: [null, 13000, null, "unknown"],
      edited: [null, 12000, null, "unknown"],
      otherSupplier: [null, 13000, null, "unknown"],
      otherAdapter: [null, 13000, null, "unknown"],
      otherCard: [null, 13000, null, "unknown"],
      noEvidence: [null, 13000, null, "unknown"],
      partialUnpriced: [null, 13000, null, "unknown"],
      afterLatestRun: [null, 13000, null, "unknown"],
      writtenByRunning: [null, 13000, null, "unknown"],
      writtenByFailed: [null, 13000, null, "unknown"],
      writtenByBlocked: [null, 13000, null, "unknown"],
    });
    assert.deepEqual(
      Object.fromEntries(
        Object.entries(unfinished).map(([name, { product }]) => [name, [candidateOf(result, product).reason, candidateOf(result, product).detail]])
      ),
      {
        running: ["unknown", "run-unfinished"],
        failed: ["unknown", "run-failed"],
        blocked: ["unknown", "run-failed"],
        partialNotRead: ["unknown", "not-seen-this-run"],
      }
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
      plain: "https://opt.kalyanchik.ua/9311_shlang/",
      http: "http://opt.kalyanchik.ua/9311_shlang/",
      otherHost: "https://opt.kalyanchik.ua.example.com/9311_shlang/",
      retailHost: "https://kalyanchik.ua/uk/9311_shlang/",
      credentials: "https://user:secret@opt.kalyanchik.ua/9311_shlang/",
      port: "https://opt.kalyanchik.ua:8443/9311_shlang/",
      query: "https://opt.kalyanchik.ua/9311_shlang/?token=secret",
      emptyQuery: "https://opt.kalyanchik.ua/9311_shlang/?",
      fragment: "https://opt.kalyanchik.ua/9311_shlang/#token",
      script: "javascript:alert(1)",
      relative: "/9311_shlang/",
      missing: null,
    };
    const cases = {};
    for (const [name, url] of Object.entries(urls)) cases[name] = await linked(kalyanchik, { url });
    const result = await resolveProducts(Object.values(cases).map((entry) => entry.product));
    const seen = Object.fromEntries(
      Object.entries(cases).map(([name, { product }]) => [name, [offerOf(result, product).url, groupOf(result, product).warnings]])
    );

    assert.deepEqual(seen, {
      plain: [urls.plain, []],
      ...Object.fromEntries(Object.keys(urls).filter((name) => name !== "plain").map((name) => [name, [null, ["check-link"]]])),
    });
    assert.doesNotMatch(JSON.stringify(result), /secret|example\.com|javascript/);

    const { product, card } = await linked(kalyanchik, { url: urls.query, inStock: false });
    const rejected = candidateOf(await resolveProducts([product]), product);
    assert.deepEqual([rejected.itemId, rejected.url, rejected.reason], [card.documentId, null, "out"]);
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
  assert.deepEqual(Object.keys(group.referenceOffers[0]).sort(), [...OFFER_KEYS, "reason"].sort());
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
    zeroDraft: [50000, []],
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
});

test("procurement offers follow real dealer checks", { skip: SKIP_REASON }, async () => {
  const dealerBase = HOSTS["kalyanchik-opt"];
  const sections = [`${dealerBase}component/procurement-section-a/`, `${dealerBase}component/procurement-section-b/`];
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
      .replace(
        '<input type="hidden" name="product_id"',
        '<div class="one-card__color"><span>Вид</span><ul><li><a href="javascript:void(0);" title="Синий"><input type="radio" name="option[1]" value="7"/></a></li></ul></div><input type="hidden" name="product_id"'
      );
  };
  const guestListing = ([url, price]) => `
    <main class="catalog-block__right"><div id="catalog-list">
      <div class="productions-slider__card">
        <a href="${url}"><span class="prod-name">Шланг Hornet</span></a>
        <span class="prod-price__opt">${price} грн</span>
        <a class="btn-buy">Купить</a>
      </div>
    </div></main>`;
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

  const supplier = await strapi.documents(SUPPLIER_UID).create({
    data: { name: "Kalyanchik live", baseUrl: dealerBase, adapter: "kalyanchik-opt", enabled: true, mode: "apply", priority: 10 },
  });
  const watches = [];
  for (const [index, listingUrl] of sections.entries()) {
    watches.push(await strapi.documents(SUPPLIER_WATCH_UID).create({ data: { supplier: supplier.documentId, title: `Section ${index}`, listingUrl } }));
  }
  const guest = new Map(sections.map((url, index) => [url, guestListing(cards[index])]));
  const dealer = new Map();
  let clock = Date.parse("2026-12-20T03:00:00.000Z");
  const tick = () => {
    clock += 1000;
    return new Date(clock);
  };
  const run = ({ watchDocumentIds = null, loginFailed = false } = {}) => {
    clock += DAY;
    const fetchText = async (url) => (guest.has(url) ? { url, text: guest.get(url) } : { url, text: productPage(...cards.find(([cardUrl]) => cardUrl === url)) });
    const sessionFetchText = async (url, options) => {
      if (options?.form && !loginFailed) return { url, text: "Account" };
      if (options?.form || url === `${dealerBase}login/`) return { url, text: fixture("kalyanchik-dealer-login.html") };
      return { url, text: dealer.get(url) };
    };
    const env = { KALYANCHIK_DEALER_LOGIN: "test-user", KALYANCHIK_DEALER_PASSWORD: "test-password" };
    return runSupplier({
      strapi,
      supplier: supplier.documentId,
      now: tick,
      watchDocumentIds,
      deps: { fetchText, sessionFetchText, env, refresh: async () => ({ ok: true }) },
    });
  };
  const itemOf = (externalId) =>
    strapi.db.query(SUPPLIER_ITEM_UID).findOne({ where: { supplier: { documentId: supplier.documentId }, externalId } });

  dealer.set(sections[0], dealerSection(cards[0], 130, "817"));
  dealer.set(sections[1], dealerSection(cards[1], 171, "B-01"));
  const fullRun = await run();
  assert.equal(fullRun.status, "ok", JSON.stringify(fullRun.reason));

  const products = [await createProduct(), await createProduct()];
  const items = [await itemOf("10253"), await itemOf("10254")];
  for (const [index, product] of products.entries()) await link(product, items[index], "Синий");
  const order = await insertOrder(products.map((product) => lineOf(product)));
  const read = async () => {
    const result = await resolve(order, new Date(clock + 1000));
    return products.map((product) => {
      const entry = manualOf(result, product);
      if (entry) return [entry.reason, entry.candidates.map((c) => [c.reason, c.detail])];
      const offer = offerOf(result, product);
      return [offer.currentCostKop, offer.previousCostKop, offer.priceScope, offer.colorSku, offer.skuStatus];
    });
  };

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

  await strapi.db.query(SUPPLIER_UID).update({ where: { id: supplier.id }, data: { lastRunStatus: "running" } });
  assert.deepEqual((await read())[0], ["no-eligible-source", [["unknown", "run-unfinished"]]], "an unfinished run confirms nothing");
});

test("procurement offers add up one card and variant across assigned groups", () => {
  const offer = (fields) => ({ source: "kalyanchik", itemId: "card-1", option: "Синій", colorSku: null, ...fields });
  const group = (key, quantity, positions) => ({ key, quantity, lines: positions.map((position) => ({ position })) });
  const demand = sourceDemand([
    { group: group("a", 1, [3]), offer: offer({}) },
    { group: group("b", 1, [1]), offer: offer({ option: " синій" }) },
    { group: group("c", 1, [2]), offer: offer({ option: "Червоний" }) },
    { group: group("d", 1, [4]), offer: offer({ itemId: "card-2", option: null }) },
    { group: group("e", 1, [5]), offer: offer({ itemId: "card-3", option: null }) },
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
});
