import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";

import { CONFIRMED, createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { packingFees, priceOffer, summarizePlan } = require("../src/supplier-procurement/money.js");
const { readOrderReportConfig, readPackingFee } = require("../src/order-report/settings.js");
const { loadOrders } = require("../src/supplier-procurement/orders.js");
const { readSnapshot } = require("../src/supplier-procurement/snapshot.js");
const { loadCatalog } = require("../src/supplier-procurement/catalog.js");
const { resolveOffers } = require("../src/supplier-procurement/offers.js");
const { buildDealerEvidence } = require("../src/supplier-watch/dealer-evidence.js");
const { setOwnStock } = require("../src/supplier-watch/own-stock.js");
const adapter = require("../src/supplier-watch/adapters/kalyanchik-opt.js");
const {
  SUPPLIER_ITEM_UID,
  SUPPLIER_LINK_UID,
  SUPPLIER_UID,
  SUPPLIER_WATCH_SETTINGS_UID,
} = require("../src/supplier-watch/content-types.js");

const NOW = new Date("2026-12-28T10:00:00.000Z");
const FULL = new Date("2026-12-27T03:00:00.000Z");
const SEEN = new Date("2026-12-27T03:00:01.000Z");
const READ = "2026-12-27T03:00:02.000Z";
const SITE = "https://opt.kalyanchik.ua";
const HOSTS = { "kalyanchik-opt": `${SITE}/`, stormhookah: "https://www.stormhookah.com.ua/" };

const OFFER = {
  source: "kalyanchik",
  supplierId: "supplier-kalyanchik",
  priority: 10,
  itemId: "card",
  model: "H-20",
  option: null,
  colorSku: null,
  skuStatus: null,
  url: `${SITE}/1_card/`,
  checkedAt: SEEN.toISOString(),
  priceCheckedAt: READ,
  tableCheckedAt: null,
  priceScope: "variant",
  currentCostKop: null,
  previousCostKop: null,
  purchasePriceKop: null,
  keepCost: false,
};
const dealer = (source, costKop, fields = {}) => ({
  ...OFFER,
  source,
  supplierId: `supplier-${source}`,
  currentCostKop: costKop,
  ...fields,
});
const stock = (purchasePriceKop) => ({
  ...Object.fromEntries(Object.keys(OFFER).map((key) => [key, null])),
  source: "own",
  purchasePriceKop,
  keepCost: false,
});
const lineOf = ([position, quantity, revenueKop], name) => ({
  position,
  odId: 500 + position,
  compositeId: `line-${position}`,
  name,
  quantity,
  revenueKop,
});
const group = (key, lines, offers, fields = {}) => ({
  key,
  name: `Товар ${key}`,
  lines: lines.map((line) => lineOf(line, `Товар ${key}`)),
  quantity: lines.reduce((sum, [, quantity]) => sum + quantity, 0),
  offers,
  referenceOffers: [],
  warnings: [],
  rejected: [],
  stock: null,
  ...fields,
});
const assign = (entry, index = 0) => ({ group: entry, offer: priceOffer(entry, entry.offers[index]) });
const manualLine = (line) => ({
  ...lineOf(line, "Без джерела"),
  key: null,
  reason: "no-source",
  until: null,
  candidates: [],
  referenceOffers: [],
});
const strapiWith = (values = {}) => ({
  config: { get: (path, fallback) => (path in values ? values[path] : fallback) },
});
const UNKNOWN_FEE = { amountKop: null, origin: "unknown" };
const fee = (amountKop, origin = "input") => ({ amountKop, origin });
const exact = { quality: "confirmed", missing: [] };
const RANGE = { source: null, key: null, positions: [], reason: "amount-out-of-range" };
const beyond = (knownKop, missing = [RANGE]) => ({ quality: "unknown", knownKop, missing });

test("procurement money keeps costs and fees separate", async (suite) => {
  const hose = group("hose", [[1, 1, 120000]], [dealer("kalyanchik", 90000), dealer("storm", 80000)]);
  const bowl = group("bowl", [[2, 1, 80000]], [dealer("kalyanchik", 50000), dealer("storm", 70000)]);

  await suite.test("one dispatch of the control order", () => {
    const fees = packingFees(strapiWith(), { kalyanchik: 20 });
    const plan = summarizePlan([assign(bowl), assign(hose)], fees, []);
    const t = plan.totals;

    assert.deepEqual([t.revenueKop, t.purchaseKop, t.costKop, t.marginKop, t.marginPercent], [200000, 140000, 140000, 60000, 30]);
    assert.deepEqual([t.packingKop, t.afterPackingKop], [2000, 58000]);
    assert.deepEqual([plan.dispatches, plan.partial, plan.warnings, t.uncoveredRevenueKop], [1, false, [], 0]);
    assert.deepEqual(Object.keys(plan), ["dispatches", "lists", "totals", "partial", "warnings"]);
    assert.deepEqual(t.details, {
      revenueKop: { ...exact, knownKop: 200000 },
      purchaseKop: { ...exact, knownKop: 140000 },
      costKop: { ...exact, knownKop: 140000 },
      marginKop: { ...exact, knownKop: 60000 },
      marginPercent: exact,
      packingKop: { ...exact, knownKop: 2000 },
      afterPackingKop: { ...exact, knownKop: 58000 },
    });
    assert.deepEqual(plan.lists.length, 1);
    const [list] = plan.lists;
    assert.deepEqual([list.source, list.packing], ["kalyanchik", fee(2000)]);
    assert.deepEqual(
      [list.totals.revenueKop, list.totals.purchaseKop, list.totals.costKop, list.totals.marginKop, list.totals.marginPercent],
      [200000, 140000, 140000, 60000, 30]
    );
    assert.deepEqual(list.rows.map((row) => row.key), ["hose", "bowl"], "rows follow the order positions");
    assert.deepEqual(list.rows[0], {
      key: "hose",
      name: "Товар hose",
      quantity: 1,
      revenueKop: 120000,
      marginKop: 30000,
      marginPercent: 25,
      lines: [{ position: 1, quantity: 1, revenueKop: 120000, costKop: 90000, marginKop: 30000, marginPercent: 25 }],
      offer: { ...hose.offers[0], unitCostKop: 90000, purchaseKop: 90000, costKop: 90000, quality: "confirmed", reason: null },
    });
  });

  await suite.test("the cheaper split pays packing once per dealer", () => {
    const fees = packingFees(strapiWith(), { kalyanchik: 20, storm: 15, own: 7 });
    const plan = summarizePlan([assign(hose, 1), assign(bowl)], fees, []);
    const t = plan.totals;

    assert.deepEqual([plan.dispatches, t.purchaseKop, t.marginKop, t.marginPercent], [2, 130000, 70000, 35]);
    assert.deepEqual([t.packingKop, t.afterPackingKop], [3500, 66500], "the unused own stock fee is not charged");
    assert.deepEqual(plan.lists.map((list) => [list.source, list.packing.amountKop, list.totals.purchaseKop]), [
      ["storm", 1500, 80000],
      ["kalyanchik", 2000, 50000],
    ]);
  });

  await suite.test("several lines and products of one source share one fee", () => {
    const coal = group("coal", [[1, 1, 10000], [4, 2, 16000]], [dealer("kalyanchik", 5000)]);
    const tongs = group("tongs", [[2, 1, 30000]], [dealer("kalyanchik", 20000)]);
    const shelf = group("shelf", [[3, 2, 5000]], [stock(1235)]);
    const fees = { own: fee(700), storm: fee(1500), kalyanchik: fee(2000) };
    const plan = summarizePlan([assign(shelf), assign(tongs), assign(coal)], fees, []);
    const t = plan.totals;

    const own = plan.lists[1].rows[0].offer;
    assert.deepEqual([own.purchaseKop, own.costKop], [0, 2470]);
    assert.deepEqual([own.unitCostKop, own.quality, own.reason], [1235, "confirmed", null]);
    assert.deepEqual([plan.dispatches, t.packingKop], [2, 2700]);
    assert.deepEqual([t.revenueKop, t.purchaseKop, t.costKop, t.marginKop], [61000, 35000, 37470, 23530]);
    assert.deepEqual([t.marginPercent, t.afterPackingKop], [38.57, 20830]);
    assert.deepEqual(plan.lists.map((list) => [list.source, list.rows.map((row) => row.key)]), [
      ["kalyanchik", ["coal", "tongs"]],
      ["own", ["shelf"]],
    ]);
    const [row] = plan.lists[0].rows;
    assert.deepEqual([row.quantity, row.revenueKop, row.offer.costKop, row.marginKop, row.marginPercent], [3, 26000, 15000, 11000, 42.31]);
    assert.deepEqual(row.lines, [
      { position: 1, quantity: 1, revenueKop: 10000, costKop: 5000, marginKop: 5000, marginPercent: 50 },
      { position: 4, quantity: 2, revenueKop: 16000, costKop: 10000, marginKop: 6000, marginPercent: 37.5 },
    ]);
    assert.deepEqual(plan.lists[1].totals.details.purchaseKop, { ...exact, knownKop: 0 });
  });

  await suite.test("a free line has no percent and a loss keeps its sign", () => {
    const fees = { own: fee(0), storm: fee(0), kalyanchik: fee(0) };
    const totalsOf = (entry) => summarizePlan([assign(entry)], fees, []).totals;
    const free = totalsOf(group("gift", [[1, 1, 0]], [dealer("storm", 15000)]));
    const loss = totalsOf(group("sale", [[1, 1, 9000]], [dealer("storm", 10000)]));

    assert.deepEqual([free.marginPercent, loss.marginKop], [null, -1000]);
    assert.deepEqual([free.marginKop, free.afterPackingKop, free.details.marginPercent], [-15000, -15000, exact]);
    assert.deepEqual([loss.marginPercent, loss.afterPackingKop], [-11.11, -1000]);

    const percentOf = (revenueKop, costKop) => totalsOf(group("p", [[1, 1, revenueKop]], [dealer("storm", costKop)])).marginPercent;
    assert.deepEqual(
      [percentOf(300, 200), percentOf(300, 100), percentOf(800, 801), percentOf(200000, 200001), percentOf(1, 10000)],
      [33.33, 66.67, -0.13, 0, -999900]
    );
    assert.deepEqual([percentOf(20000, 19999), percentOf(20000, 20001)], [0.01, -0.01], "a half rounds away from zero");
    const ownFree = totalsOf(group("gift", [[1, 3, 0]], [stock(0)]));
    assert.deepEqual([ownFree.purchaseKop, ownFree.costKop, ownFree.marginKop, ownFree.marginPercent], [0, 0, 0, null]);
  });

  await suite.test("packing comes from the request first and from the report only for Kalyanchik", () => {
    const read = [];
    const settings = (values = {}) => ({
      config: { get: (path, fallback) => (read.push(path), path in values ? values[path] : fallback) },
      get orderReportClient() {
        throw new Error("procurement must not ask for the report client");
      },
    });

    const defaults = packingFees(settings(), undefined);
    assert.deepEqual(defaults, { own: UNKNOWN_FEE, storm: UNKNOWN_FEE, kalyanchik: fee(2000, "reportEstimate") });
    const explicit = packingFees(settings({ "order-report.packingFee": 35 }), { own: 0, storm: 12.35, kalyanchik: 0 });
    assert.deepEqual(explicit, { own: fee(0), storm: fee(1235), kalyanchik: fee(0) });
    const [noFee, zeroFee] = [defaults.storm, explicit.kalyanchik];
    assert.deepEqual([noFee.amountKop, zeroFee.amountKop], [null, 0]);
    assert.deepEqual(packingFees(settings({ "order-report.packingFee": 35 }), { storm: null, own: 7 }), {
      own: fee(700),
      storm: UNKNOWN_FEE,
      kalyanchik: fee(3500, "reportEstimate"),
    });
    assert.deepEqual(packingFees(settings(), null).kalyanchik, fee(2000, "reportEstimate"));
    assert.ok(Object.is(packingFees(settings(), { storm: -0 }).storm.amountKop, 0));
    assert.deepEqual([...new Set(read)], ["order-report.packingFee"], "only the packing setting is read");

    for (const stored of [0, 20, 35, 10_000, "40", -1, 10_001, 12.5, "x", null, undefined]) {
      const strapi = strapiWith({ "order-report.packingFee": stored });
      const expected = readOrderReportConfig(strapi).packingFee;
      assert.equal(readPackingFee(strapi), expected, String(stored));
      assert.deepEqual(packingFees(strapi, {}).kalyanchik, fee(expected * 100, "reportEstimate"), String(stored));
    }
    assert.deepEqual(
      [0, 35, 10_000, "40", -1, 10_001, 12.5].map((stored) => readPackingFee(strapiWith({ "order-report.packingFee": stored }))),
      [0, 35, 10_000, 40, 20, 20, 20]
    );
    assert.equal(readPackingFee(strapiWith()), 20);

    for (const bad of [-1, 12.345, 0.1 + 0.2, Number.NaN, Infinity, 2 ** 52]) {
      assert.throws(() => packingFees(strapiWith(), { storm: bad }), RangeError, String(bad));
    }
    for (const bad of ["15", true, {}, [15]]) {
      assert.throws(() => packingFees(strapiWith(), { storm: bad }), TypeError, JSON.stringify(bad));
    }
    for (const bad of [{ stormhookah: 15 }, { "kalyanchik-opt": 20 }, { own: 0, toString: 1 }, [20], "20", 20]) {
      assert.throws(() => packingFees(strapiWith(), bad), TypeError, JSON.stringify(bad));
    }
  });

  await suite.test("only an offer priced for its own group can be counted", () => {
    const reference = { ...dealer("storm", 70000), reason: "own-stock", warnings: [] };
    const shelf = group("shelf", [[1, 1, 100000]], [stock(45000)], { referenceOffers: [reference] });
    const fees = { own: fee(0), storm: fee(0), kalyanchik: fee(0) };

    assert.throws(() => priceOffer(shelf, reference), TypeError);
    assert.throws(() => priceOffer(shelf, { ...shelf.offers[0] }), TypeError);
    assert.throws(() => priceOffer(shelf, hose.offers[0]), TypeError);
    const priced = priceOffer(shelf, shelf.offers[0]);
    assert.ok(Object.isFrozen(priced));
    assert.deepEqual(Object.keys(priced), [...Object.keys(OFFER), "unitCostKop", "purchaseKop", "costKop", "quality", "reason"]);
    assert.deepEqual(Object.keys(shelf.offers[0]), Object.keys(OFFER), "the offer of the group is left as it was");

    assert.throws(() => summarizePlan([{ group: shelf, offer: shelf.offers[0] }], fees, []), TypeError);
    assert.throws(() => summarizePlan([{ group: shelf, offer: { ...priced } }], fees, []), TypeError);
    assert.throws(() => summarizePlan([{ group: hose, offer: priced }], fees, []), TypeError);
    assert.throws(() => summarizePlan([assign(shelf), assign(shelf)], fees, []), TypeError);
    assert.throws(() => summarizePlan([assign(shelf)], fees, [manualLine([1, 1, 5000])]), TypeError);
    assert.equal(summarizePlan([{ group: shelf, offer: priced }], fees, []).totals.costKop, 45000);
  });

  await suite.test("a sum outside safe integers is unknown, never rounded", () => {
    const fees = { own: fee(0), storm: fee(0), kalyanchik: fee(0) };
    const bulk = group("bulk", [[1, 2 ** 50, 100]], [dealer("storm", 10000)]);
    const priced = priceOffer(bulk, bulk.offers[0]);
    assert.deepEqual(
      [priced.unitCostKop, priced.purchaseKop, priced.costKop, priced.quality, priced.reason],
      [10000, null, null, "unknown", "amount-out-of-range"]
    );

    const big = Number.MAX_SAFE_INTEGER;
    const plan = summarizePlan(
      [assign(group("a", [[1, 1, big]], [stock(0)])), assign(group("b", [[2, 1, big]], [stock(0)]))],
      fees,
      []
    );
    assert.deepEqual([plan.totals.revenueKop, plan.totals.marginKop, plan.totals.costKop], [null, null, 0]);
    assert.deepEqual(plan.totals.details.revenueKop, {
      quality: "unknown",
      knownKop: null,
      missing: [{ source: null, key: null, positions: [], reason: "amount-out-of-range" }],
    });
    assert.deepEqual(plan.lists[0].rows.map((row) => row.marginKop), [big, big]);

    const deep = summarizePlan([assign(group("c", [[1, 1, 0]], [stock(big)]))], { own: fee(2) }, []).totals;
    assert.deepEqual([deep.marginKop, deep.packingKop, deep.afterPackingKop], [-big, 2, null]);
    assert.deepEqual(deep.details.afterPackingKop, {
      quality: "unknown",
      knownKop: null,
      missing: [{ source: null, key: null, positions: [], reason: "amount-out-of-range" }],
    });
  });

  await suite.test("a packing amount of any size becomes exact kopecks", () => {
    const kopOf = (uah) => packingFees(strapiWith(), { storm: uah }).storm.amountKop;

    assert.deepEqual(
      [kopOf(70368744177664.1), kopOf(35184372088832.02), kopOf(90071992547409.9)],
      [7036874417766410, 3518437208883202, 9007199254740990]
    );
    assert.deepEqual(
      [0, 0.01, 0.07, 0.29, 0.57, 1.15, 4.35, 8.2, 12.35, 1005, 1e6].map(kopOf),
      [0, 1, 7, 29, 57, 115, 435, 820, 1235, 100500, 100000000]
    );
    for (const bad of [90071992547409.92, 2 ** 53, 1e21, 1e300, 0.001, 0.015, 1e-7, 5e-324, -0.01, -Infinity]) {
      assert.throws(() => kopOf(bad), RangeError, String(bad));
    }

    // Below 2 ** 46 hryvnias a number tells every kopeck from its neighbours.
    const limit = 2n ** 46n * 100n;
    let seed = 20261229n;
    for (let index = 0; index < 5000; index += 1) {
      seed = (seed * 6364136223846793005n + 1442695040888963407n) % 2n ** 64n;
      const kop = seed % (limit >> BigInt(index % 50));
      const text = `${kop / 100n}.${String(kop % 100n).padStart(2, "0")}`;
      assert.equal(kopOf(Number(text)), Number(kop), text);
    }
  });

  await suite.test("a sum out of range leaves what rests on it unknown and the rest as it was", () => {
    const fees = { own: fee(2), storm: fee(1500), kalyanchik: fee(2000) };
    const heavy = (key, position, source) => group(key, [[position, 1, 100000000000000]], [dealer(source, 4600000000000000)]);
    const line = (position) => ({
      position,
      quantity: 1,
      revenueKop: 100000000000000,
      costKop: 4600000000000000,
      marginKop: -4500000000000000,
      marginPercent: -4500,
    });

    const plan = summarizePlan([assign(heavy("a", 1, "storm")), assign(heavy("b", 2, "storm"))], fees, []);
    const t = plan.totals;
    assert.deepEqual([t.revenueKop, t.purchaseKop, t.costKop, t.marginKop, t.marginPercent], [200000000000000, null, null, null, null]);
    assert.deepEqual([t.packingKop, t.afterPackingKop], [1500, null]);
    assert.deepEqual(t.details, {
      revenueKop: { ...exact, knownKop: 200000000000000 },
      purchaseKop: beyond(null),
      costKop: beyond(null),
      marginKop: beyond(-9000000000000000),
      marginPercent: { quality: "unknown", missing: [RANGE] },
      packingKop: { ...exact, knownKop: 1500 },
      afterPackingKop: beyond(-9000000000001500),
    });
    const [list] = plan.lists;
    assert.deepEqual(
      [list.totals.revenueKop, list.totals.costKop, list.totals.marginKop, list.totals.marginPercent],
      [200000000000000, null, null, null]
    );
    assert.deepEqual(
      [list.totals.details.marginKop, list.totals.details.marginPercent],
      [beyond(-9000000000000000), { quality: "unknown", missing: [RANGE] }]
    );
    assert.deepEqual(
      list.rows.map((row) => [row.offer.costKop, row.marginKop, row.marginPercent, row.lines]),
      [1, 2].map((position) => [4600000000000000, -4500000000000000, -4500, [line(position)]])
    );
    assert.deepEqual(plan.warnings, ["purchase-unknown", "cost-unknown"]);

    const split = summarizePlan([assign(heavy("a", 1, "storm")), assign(heavy("b", 2, "kalyanchik"))], fees, []);
    assert.deepEqual(
      split.lists.map(({ source, totals }) => [source, totals.costKop, totals.marginKop, totals.marginPercent, totals.details.marginKop]),
      ["storm", "kalyanchik"].map((source) => [
        source,
        4600000000000000,
        -4500000000000000,
        -4500,
        { ...exact, knownKop: -4500000000000000 },
      ]),
      "a list whose own sums fit stays known"
    );
    assert.deepEqual(
      [split.totals.costKop, split.totals.marginKop, split.totals.marginPercent, split.totals.packingKop, split.totals.afterPackingKop],
      [null, null, null, 3500, null]
    );
    assert.deepEqual(split.totals.details.afterPackingKop, beyond(-9000000000003500));

    const stale = group("stale", [[3, 1, 120000]], [dealer("storm", null, { priceScope: "unknown" })]);
    const shared = group("shared", [[4, 1, 20000]], [dealer("kalyanchik", 13000, { priceScope: "card" })]);
    const unconfirmed = { source: "storm", key: "stale", positions: [3], reason: "price-unconfirmed" };
    const mixed = summarizePlan(
      [assign(heavy("a", 1, "storm")), assign(heavy("b", 2, "storm")), assign(stale), assign(shared)],
      fees,
      []
    ).totals;
    assert.deepEqual(mixed.details.costKop, beyond(null, [unconfirmed, RANGE]));
    assert.deepEqual(mixed.details.marginKop, beyond(-8999999999993000, [unconfirmed, RANGE]));
    assert.deepEqual(mixed.details.marginPercent, { quality: "unknown", missing: [unconfirmed, RANGE] });
    assert.deepEqual(mixed.details.afterPackingKop, beyond(-8999999999996500, [unconfirmed, RANGE]));
    assert.deepEqual(mixed.details.revenueKop, { ...exact, knownKop: 200000000140000 });

    const big = Number.MAX_SAFE_INTEGER;
    const wide = summarizePlan(
      [assign(group("a", [[1, 1, big]], [stock(0)])), assign(group("b", [[2, 1, big]], [stock(0)]))],
      fees,
      []
    ).totals;
    assert.deepEqual([wide.revenueKop, wide.costKop, wide.marginKop, wide.marginPercent, wide.afterPackingKop], [null, 0, null, null, null]);
    assert.deepEqual([wide.details.marginKop, wide.details.afterPackingKop], [beyond(null), beyond(null)]);
    assert.deepEqual([wide.details.marginPercent, wide.details.costKop], [{ quality: "unknown", missing: [RANGE] }, { ...exact, knownKop: 0 }]);

    const rich = (key, position) => group(key, [[position, 1, 5000000000000000]], [dealer("storm", 4000000000000000)]);
    const earned = summarizePlan([assign(rich("a", 1)), assign(rich("b", 2))], fees, []).totals;
    assert.deepEqual([earned.revenueKop, earned.costKop, earned.marginKop, earned.marginPercent], [null, 8000000000000000, null, null]);
    assert.deepEqual(
      [earned.details.revenueKop, earned.details.costKop, earned.details.marginKop],
      [beyond(null), { ...exact, knownKop: 8000000000000000 }, beyond(2000000000000000)]
    );
    assert.deepEqual(earned.details.afterPackingKop, beyond(1999999999998500));

    const dear = summarizePlan(
      [assign(heavy("a", 1, "storm")), assign(heavy("b", 2, "kalyanchik"))],
      { storm: fee(big), kalyanchik: fee(big) },
      []
    ).totals;
    assert.deepEqual([dear.details.packingKop, dear.details.afterPackingKop], [beyond(null), beyond(null)], "one mark for both sides");

    const unpriced = group("shelf", [[2, 1, 30000]], [stock(null)]);
    const noCost = { source: "own", key: "shelf", positions: [2], reason: "purchase-price-missing" };
    const deep = summarizePlan([assign(group("c", [[1, 1, 0]], [stock(big)])), assign(unpriced)], fees, []).totals;
    assert.deepEqual([deep.marginKop, deep.packingKop, deep.afterPackingKop], [null, 2, null]);
    assert.deepEqual(deep.details.marginKop, beyond(-big, [noCost]));
    assert.deepEqual(deep.details.afterPackingKop, beyond(null, [noCost, RANGE]), "a known part that does not fit is named");
  });

  await suite.test("a percent out of range is told apart from zero revenue", () => {
    const fees = { own: fee(0), storm: fee(0), kalyanchik: fee(0) };
    const planOf = (revenueKop, offer) => summarizePlan([assign(group("p", [[1, 1, revenueKop]], [offer]))], fees, []);
    const unknown = { quality: "unknown", missing: [RANGE] };

    const plan = planOf(100, dealer("storm", 100000000000000));
    const t = plan.totals;
    assert.deepEqual(
      [t.revenueKop, t.costKop, t.marginKop, t.afterPackingKop, t.marginPercent],
      [100, 100000000000000, -99999999999900, -99999999999900, null]
    );
    assert.deepEqual(t.details.marginPercent, unknown);
    assert.deepEqual(
      [t.details.costKop, t.details.marginKop, t.details.afterPackingKop],
      [100000000000000, -99999999999900, -99999999999900].map((knownKop) => ({ ...exact, knownKop }))
    );
    assert.deepEqual(plan.lists[0].totals.details.marginPercent, unknown);
    const [row] = plan.lists[0].rows;
    assert.deepEqual(
      [row.marginKop, row.marginPercent, row.lines[0].marginKop, row.lines[0].marginPercent],
      [-99999999999900, null, -99999999999900, null]
    );
    assert.deepEqual(plan.warnings, []);

    const free = planOf(0, dealer("storm", 15000)).totals;
    assert.deepEqual([free.marginPercent, free.details.marginPercent], [null, exact]);
    const freeShared = planOf(0, dealer("kalyanchik", 13000, { priceScope: "card" })).totals;
    assert.deepEqual([freeShared.marginPercent, freeShared.details.marginPercent], [null, { quality: "estimated", missing: [] }]);
    const sharedBeyond = planOf(100, dealer("kalyanchik", 100000000000000, { priceScope: "card" })).totals;
    assert.deepEqual([sharedBeyond.details.marginKop.quality, sharedBeyond.details.marginPercent], ["estimated", unknown]);

    const percentOf = (costKop) => planOf(10000, dealer("storm", costKop)).totals;
    assert.deepEqual(
      [percentOf(7036874417776399).marginPercent, percentOf(7036874417776490).marginPercent, percentOf(7036874417776491).marginPercent],
      [-70368744177663.99, -70368744177664.9, null],
      "a percent is given only when the number carries its two decimals"
    );
    assert.deepEqual(percentOf(7036874417776491).details.marginPercent, unknown);
    assert.deepEqual(percentOf(7036874417776490).details.marginPercent, exact);
  });

  await suite.test("lines keep a cost their group total cannot hold", () => {
    const fees = { own: fee(0), storm: fee(0), kalyanchik: fee(0) };
    const pair = group("q", [[1, 1, 100000000000000], [2, 1, 100000000000000]], [dealer("storm", 4600000000000000)]);
    const priced = priceOffer(pair, pair.offers[0]);
    assert.deepEqual(
      [priced.unitCostKop, priced.purchaseKop, priced.costKop, priced.quality, priced.reason],
      [4600000000000000, null, null, "unknown", "amount-out-of-range"]
    );

    const plan = summarizePlan([{ group: pair, offer: priced }], fees, []);
    const t = plan.totals;
    const [row] = plan.lists[0].rows;
    assert.deepEqual([row.revenueKop, row.marginKop, row.marginPercent], [200000000000000, null, null]);
    assert.deepEqual(
      row.lines,
      [1, 2].map((position) => ({
        position,
        quantity: 1,
        revenueKop: 100000000000000,
        costKop: 4600000000000000,
        marginKop: -4500000000000000,
        marginPercent: -4500,
      }))
    );
    const missing = [{ source: "storm", key: "q", positions: [1, 2], reason: "amount-out-of-range" }];
    assert.deepEqual([t.costKop, t.marginKop, t.marginPercent, t.afterPackingKop], [null, null, null, null]);
    assert.deepEqual([t.details.costKop, t.details.marginKop], [beyond(0, missing), beyond(0, missing)], "a line is not added to the known part of its group");
    assert.deepEqual(t.details.marginPercent, { quality: "unknown", missing });

    const bulk = group("bulk", [[1, 2 ** 50, 100], [2, 3, 100]], [dealer("storm", 10000)]);
    const bulkLines = summarizePlan([assign(bulk)], fees, []).lists[0].rows[0].lines;
    assert.deepEqual(bulkLines.map((entry) => [entry.costKop, entry.marginKop, entry.marginPercent]), [[null, null, null], [30000, -29900, -29900]]);

    const stale = group("stale", [[1, 1, 120000]], [dealer("storm", null, { priceScope: "unknown", previousCostKop: 90000 })]);
    const [staleLine] = summarizePlan([assign(stale)], fees, []).lists[0].rows[0].lines;
    assert.deepEqual([staleLine.costKop, staleLine.marginKop], [null, null]);

    const half = group("half", [[1, 0.5, 100]], [dealer("storm", 10000)]);
    const [halfRow] = summarizePlan([assign(half)], fees, []).lists[0].rows;
    assert.deepEqual([halfRow.offer.costKop, halfRow.lines[0].costKop], [null, null], "a quantity that is not a whole number has no cost");
  });

  await suite.test("a group with revenue out of range and no cost names both gaps", () => {
    const fees = { own: fee(0), storm: fee(0), kalyanchik: fee(0) };
    const half = 4600000000000000;
    const gap = (source, key, positions, reason) => ({ source, key, positions, reason });
    const shelfGap = (reason) => gap("own", "shelf", [1, 3], reason);
    const both = [shelfGap("amount-out-of-range"), shelfGap("purchase-price-missing")];
    const shelf = () => group("shelf", [[1, 1, half], [3, 1, half]], [stock(null)]);
    const crate = () => group("crate", [[2, 1, 10000]], [stock(2300)]);

    const plan = summarizePlan([assign(shelf()), assign(crate())], fees, []);
    const t = plan.totals;
    assert.deepEqual(
      [t.revenueKop, t.purchaseKop, t.costKop, t.marginKop, t.marginPercent, t.packingKop, t.afterPackingKop],
      [null, 0, null, null, null, 0, null]
    );
    assert.deepEqual(t.details, {
      revenueKop: beyond(10000, [shelfGap("amount-out-of-range")]),
      purchaseKop: { ...exact, knownKop: 0 },
      costKop: beyond(2300, [shelfGap("purchase-price-missing")]),
      marginKop: beyond(7700, both),
      marginPercent: { quality: "unknown", missing: both },
      packingKop: { ...exact, knownKop: 0 },
      afterPackingKop: beyond(7700, both),
    });
    const [list] = plan.lists;
    assert.deepEqual([plan.lists.length, list.source], [1, "own"]);
    assert.deepEqual(list.totals.details, {
      revenueKop: beyond(10000, [shelfGap("amount-out-of-range")]),
      purchaseKop: { ...exact, knownKop: 0 },
      costKop: beyond(2300, [shelfGap("purchase-price-missing")]),
      marginKop: beyond(7700, both),
      marginPercent: { quality: "unknown", missing: both },
    });
    assert.deepEqual(
      list.rows.map((row) => [row.key, row.revenueKop, row.offer.costKop, row.marginKop, row.marginPercent, row.lines.map((line) => line.position)]),
      [["shelf", null, null, null, null, [1, 3]], ["crate", 10000, 2300, 7700, 77, [2]]]
    );
    assert.deepEqual(plan.warnings, ["revenue-unknown", "cost-unknown"]);
    const named = Object.values(t.details).flatMap((detail) => detail.missing);
    assert.ok(named.every((entry) => entry.key === "shelf"), "no mark for the whole plan and none for the other row");
    assert.notEqual(t.details.marginKop.missing[0].positions, t.details.marginKop.missing[1].positions, "each entry holds its own positions");

    const alone = summarizePlan([assign(shelf())], fees, []).totals.details;
    assert.deepEqual([alone.marginKop, alone.marginPercent, alone.afterPackingKop], [beyond(0, both), { quality: "unknown", missing: both }, beyond(0, both)]);

    const stale = group("stale", [[1, 1, half], [2, 1, half]], [dealer("storm", null, { priceScope: "unknown" })]);
    const staleGaps = ["amount-out-of-range", "price-unconfirmed"].map((reason) => gap("storm", "stale", [1, 2], reason));
    assert.deepEqual(summarizePlan([assign(stale)], fees, []).totals.details.marginKop, beyond(0, staleGaps));

    const wide = group("wide", [[1, 1, half], [2, 1, half]], [dealer("storm", half)]);
    const wideGap = [gap("storm", "wide", [1, 2], "amount-out-of-range")];
    const twice = summarizePlan([assign(wide)], fees, []).totals.details;
    assert.deepEqual([twice.marginKop, twice.marginPercent, twice.afterPackingKop], [beyond(0, wideGap), { quality: "unknown", missing: wideGap }, beyond(0, wideGap)], "one cause is named once");

    const free = group("free", [[1, 1, half], [2, 1, half]], [stock(0)]);
    assert.deepEqual(summarizePlan([assign(free)], fees, []).totals.details.marginKop, beyond(0, [gap("own", "free", [1, 2], "amount-out-of-range")]));
    const unpriced = group("unpriced", [[1, 1, 30000]], [stock(null)]);
    assert.deepEqual(summarizePlan([assign(unpriced)], fees, []).totals.details.marginKop, beyond(0, [gap("own", "unpriced", [1], "purchase-price-missing")]));

    const heavy = (key, position) => group(key, [[position, 1, 100000000000000]], [dealer("storm", half)]);
    const mixed = summarizePlan([assign(shelf()), assign(heavy("a", 2)), assign(heavy("b", 4))], fees, []).totals.details;
    assert.deepEqual(mixed.costKop, beyond(null, [shelfGap("purchase-price-missing"), RANGE]));
    assert.deepEqual(mixed.marginKop, beyond(-9000000000000000, [...both, RANGE]));
    assert.deepEqual(mixed.marginPercent, { quality: "unknown", missing: [...both, RANGE] });
    assert.deepEqual(mixed.afterPackingKop, beyond(-9000000000000000, [...both, RANGE]), "the mark of a sum that does not fit stays single beside them");
  });

  await suite.test("an empty plan adds up to nothing", () => {
    const plan = summarizePlan([], { own: UNKNOWN_FEE, storm: UNKNOWN_FEE, kalyanchik: UNKNOWN_FEE }, [manualLine([1, 1, 5000])]);
    const t = plan.totals;
    assert.deepEqual([plan.dispatches, plan.lists, plan.partial, plan.warnings], [0, [], true, ["uncovered-lines"]]);
    assert.deepEqual(
      [t.revenueKop, t.purchaseKop, t.costKop, t.marginKop, t.marginPercent, t.packingKop, t.afterPackingKop, t.uncoveredRevenueKop],
      [0, 0, 0, 0, null, 0, 0, 5000]
    );
  });
});

test("procurement money marks estimates", async (suite) => {
  const fees = { own: fee(0), storm: fee(1500), kalyanchik: fee(2000) };
  const bowl = group("bowl", [[2, 1, 100000]], [dealer("storm", 80000)]);
  const missingOf = (entry, reason) => ({
    source: entry.offers[0].source,
    key: entry.key,
    positions: entry.lines.map((line) => line.position),
    reason,
  });

  await suite.test("a kept-cost brand counts the manual cost and never the site price", () => {
    const promo = { keepCost: true, purchasePriceKop: 60000 };
    const mix = group("swipe", [[1, 1, 80000]], [dealer("kalyanchik", 30000, promo)]);
    const swipe = priceOffer(mix, mix.offers[0]);

    assert.deepEqual([swipe.purchaseKop, swipe.costKop, swipe.quality], [null, 60000, "estimated"]);
    assert.deepEqual([swipe.unitCostKop, swipe.reason, swipe.currentCostKop], [60000, "accounting-estimate", 30000]);

    const plan = summarizePlan([{ group: mix, offer: swipe }, assign(bowl)], fees, []);
    const t = plan.totals;
    assert.deepEqual([t.revenueKop, t.purchaseKop, t.costKop, t.marginKop, t.marginPercent], [180000, null, 140000, 40000, 22.22]);
    assert.deepEqual([t.packingKop, t.afterPackingKop], [3500, 36500]);
    assert.deepEqual(t.details.purchaseKop, {
      quality: "unknown",
      knownKop: 80000,
      missing: [missingOf(mix, "kept-cost-payment-unknown")],
    });
    assert.deepEqual(
      ["costKop", "marginKop", "marginPercent", "afterPackingKop", "packingKop", "revenueKop"].map((name) => t.details[name].quality),
      ["estimated", "estimated", "estimated", "estimated", "confirmed", "confirmed"]
    );
    assert.deepEqual(plan.warnings, ["purchase-unknown", "cost-estimated"]);
    assert.deepEqual([plan.lists[0].rows[0].marginKop, plan.lists[0].totals.purchaseKop], [20000, null]);

    const cases = {
      twoUnits: [group("s", [[1, 2, 160000]], [dealer("kalyanchik", 30000, promo)]), [60000, null, 120000, "estimated", "accounting-estimate"]],
      stalePromo: [
        group("s", [[1, 1, 80000]], [dealer("kalyanchik", null, { ...promo, priceScope: "unknown", previousCostKop: 30000 })]),
        [60000, null, 60000, "estimated", "accounting-estimate"],
      ],
      sharedCard: [
        group("s", [[1, 1, 80000]], [dealer("kalyanchik", 30000, { ...promo, priceScope: "card" })]),
        [60000, null, 60000, "estimated", "accounting-estimate"],
      ],
      zeroCost: [
        group("s", [[1, 1, 80000]], [dealer("storm", 30000, { keepCost: true, purchasePriceKop: 0 })]),
        [0, null, 0, "estimated", "accounting-estimate"],
      ],
      noManualCost: [
        group("s", [[1, 1, 80000]], [dealer("kalyanchik", 30000, { keepCost: true })]),
        [null, null, null, "unknown", "purchase-price-missing"],
      ],
      draftsDiffer: [
        group("s", [[1, 1, 80000]], [dealer("kalyanchik", 30000, { keepCost: true })], { warnings: ["purchase-price-conflict"] }),
        [null, null, null, "unknown", "purchase-price-conflict"],
      ],
    };
    for (const [name, [entry, expected]] of Object.entries(cases)) {
      const priced = priceOffer(entry, entry.offers[0]);
      assert.deepEqual([priced.unitCostKop, priced.purchaseKop, priced.costKop, priced.quality, priced.reason], expected, name);
    }

    const [bare] = cases.noManualCost;
    const unpriced = summarizePlan([assign(bare), assign(bowl)], fees, []).totals;
    assert.deepEqual([unpriced.costKop, unpriced.marginKop, unpriced.marginPercent, unpriced.afterPackingKop], [null, null, null, null]);
    assert.deepEqual(unpriced.details.marginKop, {
      quality: "unknown",
      knownKop: 20000,
      missing: [missingOf(bare, "purchase-price-missing")],
    });
    assert.deepEqual(unpriced.details.marginPercent, { quality: "unknown", missing: [missingOf(bare, "purchase-price-missing")] });
  });

  await suite.test("a dealer price counts only when it is the current price of the variant or its card", () => {
    const cases = {
      variant: [dealer("storm", 80000), [80000, 80000, 80000, "confirmed", null]],
      card: [dealer("kalyanchik", 13000, { priceScope: "card", option: "синій" }), [13000, 13000, 13000, "estimated", "card-price"]],
      variantRequired: [dealer("kalyanchik", null, { priceScope: "variantRequired" }), [null, null, null, "unknown", "variant-price-required"]],
      variantRequiredWithCardSum: [
        dealer("kalyanchik", 13000, { priceScope: "variantRequired" }),
        [null, null, null, "unknown", "variant-price-required"],
      ],
      unconfirmed: [
        dealer("storm", null, { priceScope: "unknown", priceCheckedAt: null, previousCostKop: 90000 }),
        [null, null, null, "unknown", "price-unconfirmed"],
      ],
      neverRead: [dealer("storm", null, { priceScope: "unknown", priceCheckedAt: null }), [null, null, null, "unknown", "price-unconfirmed"]],
      accountingCostBesideDealer: [
        dealer("storm", null, { priceScope: "unknown", purchasePriceKop: 45000 }),
        [null, null, null, "unknown", "price-unconfirmed"],
      ],
      accountingCostBesidePrice: [dealer("storm", 80000, { purchasePriceKop: 45000 }), [80000, 80000, 80000, "confirmed", null]],
      scopeWithoutPrice: [dealer("kalyanchik", null, { priceScope: "card" }), [null, null, null, "unknown", "price-unconfirmed"]],
      zeroPrice: [dealer("storm", 0), [null, null, null, "unknown", "price-unconfirmed"]],
      brokenPrice: [dealer("storm", 800.5), [null, null, null, "unknown", "price-unconfirmed"]],
      unknownScope: [dealer("storm", 80000, { priceScope: "retail" }), [null, null, null, "unknown", "price-unconfirmed"]],
    };
    for (const [name, [offer, expected]] of Object.entries(cases)) {
      const entry = group(name, [[1, 1, 100000]], [offer]);
      const priced = priceOffer(entry, offer);
      assert.deepEqual([priced.unitCostKop, priced.purchaseKop, priced.costKop, priced.quality, priced.reason], expected, name);
      assert.equal(priced.previousCostKop, offer.previousCostKop, name);
    }
    const twoUnits = group("hose", [[1, 2, 40000]], [dealer("kalyanchik", 13000, { priceScope: "card" })]);
    assert.deepEqual(
      [priceOffer(twoUnits, twoUnits.offers[0]).purchaseKop, priceOffer(twoUnits, twoUnits.offers[0]).costKop],
      [26000, 26000]
    );

    const stale = group("stale", [[1, 1, 120000]], [cases.unconfirmed[0]]);
    const plan = summarizePlan([assign(stale), assign(bowl)], fees, []);
    const t = plan.totals;
    assert.deepEqual([t.revenueKop, t.purchaseKop, t.costKop, t.marginKop, t.marginPercent], [220000, null, null, null, null]);
    assert.deepEqual([t.packingKop, t.afterPackingKop], [1500, null]);
    const missing = [missingOf(stale, "price-unconfirmed")];
    assert.deepEqual(t.details.purchaseKop, { quality: "unknown", knownKop: 80000, missing });
    assert.deepEqual(t.details.costKop, { quality: "unknown", knownKop: 80000, missing });
    assert.deepEqual(t.details.marginKop, { quality: "unknown", knownKop: 20000, missing });
    assert.deepEqual(t.details.afterPackingKop, { quality: "unknown", knownKop: 18500, missing });
    assert.deepEqual(plan.warnings, ["purchase-unknown", "cost-unknown"]);
    const [row] = plan.lists[0].rows;
    assert.deepEqual([row.revenueKop, row.marginKop, row.marginPercent, row.lines[0].costKop, row.lines[0].marginKop], [120000, null, null, null, null]);

    const shared = group("shared", [[1, 1, 20000]], [cases.card[0]]);
    const estimate = summarizePlan([assign(shared), assign(bowl)], fees, []);
    assert.deepEqual([estimate.totals.purchaseKop, estimate.totals.marginKop], [93000, 27000]);
    assert.deepEqual(
      ["purchaseKop", "costKop", "marginKop", "marginPercent", "afterPackingKop"].map((name) => estimate.totals.details[name].quality),
      Array(5).fill("estimated")
    );
    assert.deepEqual(estimate.warnings, ["purchase-estimated", "cost-estimated"]);
    assert.deepEqual(estimate.lists.map((list) => list.totals.details.costKop.quality), ["estimated", "confirmed"]);
  });

  await suite.test("own stock adds no purchase and keeps an unknown cost unknown", () => {
    const priceOf = (entry) => {
      const { unitCostKop, purchaseKop, costKop, quality, reason } = priceOffer(entry, entry.offers[0]);
      return [unitCostKop, purchaseKop, costKop, quality, reason];
    };
    const unpriced = group("shelf", [[1, 2, 30000]], [stock(null)]);
    assert.deepEqual(priceOf(group("shelf", [[1, 2, 30000]], [stock(45000)])), [45000, 0, 90000, "confirmed", null]);
    assert.deepEqual(priceOf(group("shelf", [[1, 2, 30000]], [stock(0)])), [0, 0, 0, "confirmed", null]);
    assert.deepEqual(priceOf(unpriced), [null, 0, null, "unknown", "purchase-price-missing"]);
    assert.deepEqual(
      priceOf(group("shelf", [[1, 2, 30000]], [stock(null)], { warnings: ["check-stock", "purchase-price-conflict"] })),
      [null, 0, null, "unknown", "purchase-price-conflict"]
    );
    assert.deepEqual(priceOf(group("shelf", [[1, 1, 30000]], [{ ...stock(45000), currentCostKop: 100 }])), [45000, 0, 45000, "confirmed", null]);

    const t = summarizePlan([assign(unpriced), assign(bowl)], fees, []).totals;
    assert.deepEqual([t.purchaseKop, t.costKop, t.marginKop, t.packingKop, t.afterPackingKop], [80000, null, null, 1500, null]);
    assert.deepEqual(t.details.purchaseKop, { ...exact, knownKop: 80000 });
    assert.deepEqual(t.details.costKop.missing, [missingOf(unpriced, "purchase-price-missing")]);
  });

  await suite.test("a packing estimate and an unknown fee carry over to what depends on them", () => {
    const hose = group("hose", [[1, 1, 120000]], [dealer("kalyanchik", 90000)]);
    const assignments = () => [assign(hose), assign(bowl)];

    const estimated = summarizePlan(assignments(), packingFees(strapiWith(), { storm: 15 }), []);
    assert.deepEqual([estimated.totals.packingKop, estimated.totals.afterPackingKop], [3500, 46500]);
    assert.deepEqual(
      ["marginKop", "packingKop", "afterPackingKop"].map((name) => estimated.totals.details[name].quality),
      ["confirmed", "estimated", "estimated"]
    );
    assert.deepEqual(estimated.warnings, ["packing-estimated"]);

    const unknown = summarizePlan(assignments(), packingFees(strapiWith(), {}), []);
    const t = unknown.totals;
    const missing = [{ source: "storm", key: null, positions: [], reason: "packing-unknown" }];
    assert.deepEqual([t.marginKop, t.marginPercent, t.packingKop, t.afterPackingKop], [50000, 22.73, null, null]);
    assert.deepEqual(t.details.packingKop, { quality: "unknown", knownKop: 2000, missing });
    assert.deepEqual(t.details.afterPackingKop, { quality: "unknown", knownKop: 48000, missing });
    assert.deepEqual(unknown.warnings, ["packing-unknown"]);
    assert.deepEqual(unknown.lists.map((list) => list.packing), [fee(2000, "reportEstimate"), UNKNOWN_FEE]);

    for (const broken of [{}, { storm: null, kalyanchik: fee(2000) }, { storm: fee(-5), kalyanchik: fee(2000) }, { storm: fee(1500, "guess"), kalyanchik: fee(2000) }, { storm: fee(15.5), kalyanchik: fee(2000) }]) {
      const plan = summarizePlan(assignments(), broken, []);
      assert.deepEqual([plan.totals.packingKop, plan.totals.afterPackingKop, plan.lists[1].packing], [null, null, UNKNOWN_FEE], JSON.stringify(broken));
    }
  });

  await suite.test("uncovered lines keep their revenue out of the covered margin", () => {
    const plan = summarizePlan([assign(bowl)], fees, [manualLine([1, 1, 50000]), manualLine([3, 2, 7000])]);
    const t = plan.totals;
    assert.deepEqual([plan.partial, plan.warnings, plan.dispatches], [true, ["uncovered-lines"], 1]);
    assert.deepEqual([t.revenueKop, t.uncoveredRevenueKop, t.costKop, t.marginKop, t.marginPercent], [100000, 57000, 80000, 20000, 20]);
    assert.deepEqual(t.details.revenueKop, { ...exact, knownKop: 100000 });
  });
});

test("procurement money counts the packing the buyer paid once for the order", async (suite) => {
  // Two lines sold at cost, 120 and 180, bought for 900 and 500: goods revenue 300, the buyer paid 20 for packing.
  const hose = () => group("hose", [[1, 1, 12000]], [dealer("kalyanchik", 90000), dealer("storm", 80000)]);
  const bowl = () => group("bowl", [[2, 1, 18000]], [dealer("kalyanchik", 50000), dealer("storm", 70000)]);
  const fees = packingFees(strapiWith(), { kalyanchik: 20, storm: 15 });
  const goodsOf = (plan) => {
    const { afterPackingKop, details: { afterPackingKop: detail, ...details }, ...sums } = plan.totals;
    return { ...plan, totals: { ...sums, details } };
  };

  await suite.test("a full plan adds it after packing and leaves the goods as they are", () => {
    const [one, other] = [hose(), bowl()];
    const assignments = () => [assign(one), assign(other)];
    const plain = summarizePlan(assignments(), fees, []);
    const paid = summarizePlan(assignments(), fees, [], 2000);
    const t = paid.totals;

    assert.deepEqual([t.revenueKop, t.purchaseKop, t.costKop, t.marginKop, t.marginPercent], [30000, 140000, 140000, -110000, -366.67]);
    assert.deepEqual([t.packingKop, t.afterPackingKop, plain.totals.afterPackingKop], [2000, -110000, -112000]);
    assert.deepEqual(t.details.afterPackingKop, { ...exact, knownKop: -110000 });
    assert.deepEqual(goodsOf(paid), goodsOf(plain), "no row, list or goods sum knows of the payment");
    assert.deepEqual(Object.keys(t), Object.keys(plain.totals));
    assert.deepEqual(paid.lists.flatMap((list) => list.rows.map((row) => row.revenueKop)), [12000, 18000]);
    assert.deepEqual(summarizePlan(assignments(), fees, [], 0), plain);
  });

  await suite.test("every dealer the order is bought from leaves the same payment", () => {
    const [one, other] = [hose(), bowl()];
    const split = summarizePlan([assign(one, 1), assign(other)], fees, [], 2000);
    const storm = summarizePlan([assign(one, 1), assign(other, 1)], fees, [], 2000);

    assert.deepEqual([split.dispatches, split.totals.marginKop, split.totals.packingKop, split.totals.afterPackingKop], [2, -100000, 3500, -101500]);
    assert.deepEqual([storm.dispatches, storm.totals.marginKop, storm.totals.packingKop, storm.totals.afterPackingKop], [1, -120000, 1500, -119500]);
  });

  await suite.test("a partial plan leaves it out", () => {
    const other = bowl();
    const manual = [manualLine([1, 1, 12000])];
    const plain = summarizePlan([assign(other)], fees, manual);
    const paid = summarizePlan([assign(other)], fees, manual, 2000);

    assert.deepEqual([paid.partial, paid.totals.revenueKop, paid.totals.marginKop, paid.totals.packingKop], [true, 18000, -32000, 2000]);
    assert.deepEqual([paid.totals.afterPackingKop, paid.totals.uncoveredRevenueKop], [-34000, 12000]);
    assert.deepEqual(paid, plain);
  });

  await suite.test("an unknown fee or cost stays unknown beside it", () => {
    const [one, other] = [hose(), bowl()];
    const noFee = summarizePlan([assign(one, 1), assign(other, 1)], packingFees(strapiWith(), {}), [], 2000);
    assert.deepEqual([noFee.totals.marginKop, noFee.totals.packingKop, noFee.totals.afterPackingKop], [-120000, null, null]);
    assert.deepEqual(noFee.totals.details.afterPackingKop, {
      quality: "unknown",
      knownKop: -118000,
      missing: [{ source: "storm", key: null, positions: [], reason: "packing-unknown" }],
    });

    const unread = group("hose", [[1, 1, 12000]], [dealer("kalyanchik", null, { priceScope: "unknown" })]);
    const noCost = summarizePlan([assign(unread), assign(other)], fees, [], 2000);
    assert.deepEqual([noCost.totals.marginKop, noCost.totals.afterPackingKop], [null, null]);
    assert.equal(noCost.totals.details.afterPackingKop.quality, "unknown");

    const estimated = summarizePlan([assign(one), assign(other)], packingFees(strapiWith(), {}), [], 2000);
    assert.deepEqual([estimated.totals.afterPackingKop, estimated.totals.details.afterPackingKop.quality], [-110000, "estimated"]);
  });

  await suite.test("a sum the payment takes out of range is not given", () => {
    const top = Number.MAX_SAFE_INTEGER;
    const rich = group("rich", [[1, 1, top]], [stock(0)]);
    const plan = summarizePlan([assign(rich)], { own: fee(0) }, [], 2000);
    assert.deepEqual([plan.totals.marginKop, plan.totals.afterPackingKop], [top, null]);
    assert.deepEqual(plan.totals.details.afterPackingKop, beyond(null));
  });

  await suite.test("only whole kopecks from zero up are a payment", () => {
    const [one, other] = [hose(), bowl()];
    for (const amount of [-1, 0.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1, "2000", null]) {
      assert.throws(() => summarizePlan([assign(one), assign(other)], fees, [], amount), TypeError, String(amount));
    }
  });
});

let app;
let strapi;
let f;
let sequence = 0;

before(async () => {
  if (SKIP_REASON) return;
  app = await startStrapi({ name: "supplier_procurement_money" });
  strapi = app.strapi;
  f = createOrderFixtures(strapi);
  await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).create({ data: { keepCostBrands: ["Swipe"] } });
});
after(() => app?.stop());

const createSupplier = (adapterName, fields = {}) => {
  sequence += 1;
  return strapi.documents(SUPPLIER_UID).create({
    data: {
      name: `${adapterName} ${sequence}`,
      baseUrl: HOSTS[adapterName],
      adapter: adapterName,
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
  const externalId = String(30000 + sequence);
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
  const dealerEvidence = {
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
  return f.createProduct({ name: `Товар ${sequence}`, ruName: `Товар ру ${sequence}`, ...fields });
};

const itemOf = (product, quantity = 1, price = 100, discount = 0) => ({
  compositeId: product.compositeId,
  odId: product.odId,
  name: product.name,
  price,
  discount,
  quantity,
});

const resolve = async (items) => {
  const order = await f.insertOrder({ status: CONFIRMED, status_changed_at: NOW, order: items });
  return readSnapshot(strapi, async (trx) => {
    const { orders } = await loadOrders(strapi, trx, { orderId: order.id }, NOW);
    const catalog = await loadCatalog(strapi, trx, orders[0].lines);
    return resolveOffers(orders[0], catalog, NOW);
  });
};

const setPurchasePrice = (product, value) => f.products().where("document_id", product.documentId).update({ purchase_price: value });

test("procurement money estimates a single visible color", { skip: SKIP_REASON }, async () => {
  const live = readFileSync(new URL("./fixtures/supplier-watch/kalyanchik-dealer-listing-live.html", import.meta.url), "utf8");
  const listingUrl = `${SITE}/component/shlangi-dlja-kaljana/`;
  const liveTable = live.slice(live.indexOf("<table>"), live.indexOf("</table>") + "</table>".length);
  const radio = (id, name) => `
    <div class="radio-inline"><label>
      <input onchange="updatePrice('category', '4966');" type="radio" name="option[2300]" value="${id}"/>
      <span title="${name}"><img src="/image/${id}.webp" width="27" height="27" alt="${name}" class="img-thumbnail" /></span>
    </label></div>`;
  const slider = (radios) => `
    <div class="slider_box_table"><table border="0" cellspacing="0" cellpadding="0" style="width: 100%;"><tr>
      <td style="width: 20px;"><a href="javascript:;"><img src="/image/l12_2.webp" alt="LEFT"/></a></td>
      <td style="width: auto;"><div class="slider_box_color"><div class="slider_sizes">${radios}</div></div></td>
      <td style="width: 20px;"><a href="javascript:;"><img src="/image/r12_2.webp" alt="RIGHT"/></a></td>
    </tr></table></div>`;
  const table = (headers, rows) => {
    const cells = (tag, values) => `<tr>${values.map((value) => `<${tag}>${value}</${tag}>`).join("")}</tr>`;
    return `<table>${cells("th", headers)}${rows.map((row) => cells("td", row)).join("")}</table>`;
  };
  const white = { name: "White", id: "5128" };
  const yellow = { name: "Yellow", id: "5129" };
  const blue = { name: "Синий", id: "8081" };
  const cases = {
    single: { markup: radio(5128, "White"), options: [white], option: "White" },
    switcher: { markup: slider(radio(5128, "White") + radio(5129, "Yellow")), options: [white, yellow], option: "Yellow" },
    skuTable: { markup: liveTable, options: [blue], option: "Синий" },
    surcharge: { markup: slider(`${radio(5128, "White")} +50 грн`), options: [white], option: "White" },
    separate: { markup: table(["Цвет", "Артикул", "Цена"], [["Синий", "817", "140 грн"]]), options: [blue], option: "Синий" },
    unclear: { markup: `${table(["Цвет", "Артикул"], [["Синий", "817"]])}140 грн`, options: [blue], option: "Синий" },
    plain: { card: 0, options: [], option: null },
  };

  const products = {};
  for (const [name, { markup, card = 1, options, option }] of Object.entries(cases)) {
    const page = markup === undefined ? live : live.replace(liveTable, markup);
    const cost = adapter.readDealerListing(page, listingUrl, listingUrl).costs[card];
    assert.deepEqual([cost.price, cost.rrp], card === 1 ? [130, 199] : [15, 39], name);
    const supplier = await createSupplier("kalyanchik-opt");
    const evidence = buildDealerEvidence({
      supplier,
      runAt: FULL,
      checkedAt: READ,
      externalId: cost.externalId,
      cost: cost.price,
      variants: [cost.variants],
      options,
      stormSku: null,
    });
    const stored = await createCard(supplier, {
      externalId: String(cost.externalId),
      url: cost.url,
      costPrice: cost.price,
      options,
      evidence: { ...evidence, runStatus: "ok" },
    });
    products[name] = await createProduct();
    await link(products[name], stored, option);
  }

  const { groups, manual } = await resolve(Object.values(products).map((product) => itemOf(product, 1, 200)));
  assert.deepEqual(manual, []);
  const fees = packingFees(strapi, { kalyanchik: 0 });
  const priced = {};
  const plans = {};
  for (const [name, product] of Object.entries(products)) {
    const entry = groups.find((candidate) => candidate.key === product.documentId);
    assert.equal(entry.offers.length, 1, name);
    priced[name] = priceOffer(entry, entry.offers[0]);
    plans[name] = summarizePlan([{ group: entry, offer: priced[name] }], fees, []);
  }
  const { single, switcher } = priced;

  assert.deepEqual(
    Object.entries(priced).map(([name, offer]) => [name, offer.priceScope, offer.colorSku]),
    [
      ["single", "card", null],
      ["switcher", "card", null],
      ["skuTable", "card", "817"],
      ["surcharge", "variantRequired", null],
      ["separate", "variantRequired", "817"],
      ["unclear", "unknown", "817"],
      ["plain", "variant", null],
    ],
    "the cases are what the dealer page reader and the offer reader make of the markup"
  );
  assert.deepEqual([single.unitCostKop, single.quality], [13000, "estimated"]);
  assert.deepEqual([switcher.unitCostKop, switcher.quality, switcher.reason], [13000, "estimated", "card-price"]);
  assert.deepEqual([priced.skuTable.unitCostKop, priced.skuTable.quality], [13000, "estimated"]);
  assert.deepEqual([priced.plain.unitCostKop, priced.plain.quality, priced.plain.reason], [1500, "confirmed", null]);
  for (const name of ["surcharge", "separate", "unclear"]) {
    assert.equal(priced[name].unitCostKop, null, name);
    assert.deepEqual([priced[name].purchaseKop, priced[name].costKop, priced[name].quality], [null, null, "unknown"], name);
  }
  assert.deepEqual(
    ["surcharge", "separate", "unclear"].map((name) => priced[name].reason),
    ["variant-price-required", "variant-price-required", "price-unconfirmed"]
  );

  const confirmedSums = (plan) =>
    ["purchaseKop", "costKop", "marginKop", "marginPercent", "afterPackingKop"].filter((name) => plan.totals.details[name].quality === "confirmed");
  for (const name of ["single", "switcher", "skuTable"]) {
    assert.deepEqual([plans[name].totals.purchaseKop, plans[name].totals.marginKop, plans[name].totals.afterPackingKop], [13000, 7000, 7000], name);
    assert.deepEqual(confirmedSums(plans[name]), [], name);
  }
  for (const name of ["surcharge", "separate", "unclear"]) {
    assert.deepEqual([plans[name].totals.purchaseKop, plans[name].totals.marginKop, plans[name].totals.afterPackingKop], [null, null, null], name);
    assert.deepEqual(confirmedSums(plans[name]), [], name);
  }
  assert.deepEqual(confirmedSums(plans.plain).length, 5);
});

test("procurement money follows resolved offers and report settings", { skip: SKIP_REASON }, async () => {
  const kalyanchik = await createSupplier("kalyanchik-opt", { priority: 10 });
  const storm = await createSupplier("stormhookah", { priority: 20 });

  const shelf = await createProduct({ stock: 5 });
  await setOwnStock(strapi, { product: shelf.documentId, ownStock: true });
  await setPurchasePrice(shelf, 500);
  await f.products().where("document_id", shelf.documentId).whereNull("published_at").update({ purchase_price: 0 });
  await link(shelf, await createCard(storm, { costPrice: 700, evidence: { stormSku: "ST-1" } }));

  const mix = await createProduct();
  await setPurchasePrice(mix, 600);
  await link(mix, await createCard(kalyanchik, { name: "Безтютюнова суміш Swipe Mango 50 г", brand: null, costPrice: 300 }));

  const bowl = await createProduct();
  await setPurchasePrice(bowl, 999);
  await link(bowl, await createCard(storm, { costPrice: 800, evidence: { stormSku: "ST-2" } }));

  const unlinked = await createProduct();

  const { groups, manual } = await resolve([
    itemOf(shelf),
    itemOf(mix, 1, 800),
    itemOf(shelf),
    itemOf(bowl, 2, 625, 20),
    itemOf(unlinked),
  ]);
  const groupOf = (product) => groups.find((entry) => entry.key === product.documentId);
  assert.deepEqual(groups.map((entry) => [entry.key, entry.quantity, entry.offers.map((offer) => offer.source)]), [
    [shelf.documentId, 2, ["own"]],
    [mix.documentId, 1, ["kalyanchik"]],
    [bowl.documentId, 2, ["storm"]],
  ]);
  assert.deepEqual(manual.map((entry) => [entry.position, entry.reason, entry.revenueKop]), [[5, "no-source", 10000]]);
  for (const entry of groups) assert.deepEqual(Object.keys(entry.offers[0]).sort(), Object.keys(OFFER).sort());

  const [reference] = groupOf(shelf).referenceOffers;
  assert.deepEqual([reference.source, reference.reason, reference.currentCostKop], ["storm", "own-stock", 70000]);
  assert.throws(() => priceOffer(groupOf(shelf), reference), TypeError, "a reference offer is never priced");

  const assignments = groups.map((entry) => ({ group: entry, offer: priceOffer(entry, entry.offers[0]) }));
  assert.deepEqual(
    assignments.map(({ offer }) => [offer.source, offer.unitCostKop, offer.purchaseKop, offer.costKop, offer.quality, offer.reason]),
    [
      ["own", 0, 0, 0, "confirmed", null],
      ["kalyanchik", 60000, null, 60000, "estimated", "accounting-estimate"],
      ["storm", 80000, 160000, 160000, "confirmed", null],
    ]
  );
  assert.deepEqual([assignments[1].offer.currentCostKop, assignments[2].offer.purchasePriceKop], [30000, null]);

  assert.equal(readPackingFee(strapi), readOrderReportConfig(strapi).packingFee);
  const fees = packingFees(strapi, { storm: 15 });
  assert.deepEqual(fees, { own: UNKNOWN_FEE, storm: fee(1500), kalyanchik: fee(2000, "reportEstimate") });

  const plan = summarizePlan(assignments, fees, manual);
  const t = plan.totals;
  assert.deepEqual([plan.dispatches, plan.partial], [3, true]);
  assert.deepEqual(plan.lists.map((list) => [list.source, list.rows.map((row) => row.lines.map((line) => line.position))]), [
    ["own", [[1, 3]]],
    ["kalyanchik", [[2]]],
    ["storm", [[4]]],
  ]);
  assert.deepEqual([t.revenueKop, t.uncoveredRevenueKop], [200000, 10000], "the line discount is in the revenue once");
  assert.equal(t.revenueKop, groups.flatMap((entry) => entry.lines).reduce((sum, line) => sum + line.revenueKop, 0));
  assert.deepEqual(plan.lists[2].rows[0].lines, [
    { position: 4, quantity: 2, revenueKop: 100000, costKop: 160000, marginKop: -60000, marginPercent: -60 },
  ]);
  assert.deepEqual([t.purchaseKop, t.costKop, t.marginKop, t.marginPercent], [null, 220000, -20000, -10]);
  assert.deepEqual([t.packingKop, t.afterPackingKop], [null, null]);
  assert.deepEqual(
    [t.details.purchaseKop.knownKop, t.details.packingKop.knownKop, t.details.afterPackingKop.knownKop],
    [160000, 3500, -23500]
  );
  assert.deepEqual(t.details.purchaseKop.missing, [
    { source: "kalyanchik", key: mix.documentId, positions: [2], reason: "kept-cost-payment-unknown" },
  ]);
  assert.deepEqual(t.details.packingKop.missing, [{ source: "own", key: null, positions: [], reason: "packing-unknown" }]);
  assert.deepEqual(plan.warnings, ["uncovered-lines", "purchase-unknown", "cost-estimated", "packing-unknown"]);

  const previous = strapi.config.get("order-report.packingFee");
  strapi.config.set("order-report.packingFee", 0);
  try {
    assert.deepEqual(packingFees(strapi, {}).kalyanchik, fee(0, "reportEstimate"));
    assert.deepEqual(packingFees(strapi, { kalyanchik: 12.5 }).kalyanchik, fee(1250));
  } finally {
    strapi.config.set("order-report.packingFee", previous);
  }
});

test("procurement money names both gaps of a stock group read from the database", { skip: SKIP_REASON }, async () => {
  const shelf = await createProduct({ stock: 5 });
  await setOwnStock(strapi, { product: shelf.documentId, ownStock: true });
  await setPurchasePrice(shelf, null);
  const crate = await createProduct({ stock: 5 });
  await setOwnStock(strapi, { product: crate.documentId, ownStock: true });
  await setPurchasePrice(crate, 23);

  const { groups, manual } = await resolve([itemOf(shelf, 1, 46000000000000), itemOf(crate), itemOf(shelf, 1, 46000000000000)]);
  assert.deepEqual(manual, []);
  const groupOf = (product) => groups.find((entry) => entry.key === product.documentId);
  assert.deepEqual(
    [shelf, crate].map((product) => [
      groupOf(product).lines.map((line) => [line.position, line.revenueKop]),
      groupOf(product).offers.map((offer) => [offer.source, offer.purchasePriceKop]),
    ]),
    [
      [[[1, 4600000000000000], [3, 4600000000000000]], [["own", null]]],
      [[[2, 10000]], [["own", 2300]]],
    ],
    "each line is safe on its own"
  );

  const fees = packingFees(strapi, { own: 0 });
  const plan = summarizePlan(groups.map((entry) => ({ group: entry, offer: priceOffer(entry, entry.offers[0]) })), fees, manual);
  const t = plan.totals;
  const gap = (reason) => ({ source: "own", key: shelf.documentId, positions: [1, 3], reason });
  const both = [gap("amount-out-of-range"), gap("purchase-price-missing")];

  assert.deepEqual(
    [t.revenueKop, t.purchaseKop, t.costKop, t.marginKop, t.marginPercent, t.packingKop, t.afterPackingKop],
    [null, 0, null, null, null, 0, null]
  );
  assert.deepEqual(t.details, {
    revenueKop: beyond(10000, [gap("amount-out-of-range")]),
    purchaseKop: { ...exact, knownKop: 0 },
    costKop: beyond(2300, [gap("purchase-price-missing")]),
    marginKop: beyond(7700, both),
    marginPercent: { quality: "unknown", missing: both },
    packingKop: { ...exact, knownKop: 0 },
    afterPackingKop: beyond(7700, both),
  });
  assert.deepEqual(plan.lists.map((list) => [list.source, list.packing, list.rows.map((row) => row.lines.map((line) => line.position))]), [
    ["own", fee(0), [[1, 3], [2]]],
  ]);
  const own = plan.lists[0].totals;
  assert.deepEqual([own.revenueKop, own.costKop, own.marginKop, own.marginPercent], [null, null, null, null]);
  assert.deepEqual(
    [own.details.revenueKop, own.details.costKop, own.details.marginKop, own.details.marginPercent],
    [beyond(10000, [gap("amount-out-of-range")]), beyond(2300, [gap("purchase-price-missing")]), beyond(7700, both), { quality: "unknown", missing: both }]
  );
  assert.deepEqual(
    plan.lists[0].rows.map((row) => [row.revenueKop, row.offer.costKop, row.offer.reason, row.marginKop]),
    [[null, null, "purchase-price-missing", null], [10000, 2300, null, 7700]]
  );
  assert.deepEqual([plan.partial, plan.warnings], [false, ["revenue-unknown", "cost-unknown"]]);
});
