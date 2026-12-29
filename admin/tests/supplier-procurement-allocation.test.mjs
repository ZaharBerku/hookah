import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { allocate } = require("../src/supplier-procurement/allocate.js");
const { packingFees } = require("../src/supplier-procurement/money.js");

const SEEN = "2026-12-27T03:00:01.000Z";
const READ = "2026-12-27T03:00:02.000Z";
const HOSTS = { kalyanchik: "https://opt.kalyanchik.ua/", storm: "https://www.stormhookah.com.ua/", depot: "https://depot.example/" };
const OFFER = {
  source: null,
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
  purchasePriceKop: null,
  keepCost: false,
};
const dealer = (source, uah, fields = {}) => ({
  ...OFFER,
  source,
  supplierId: `supplier-${source}`,
  priority: source === "kalyanchik" ? 10 : 20,
  checkedAt: SEEN,
  priceCheckedAt: READ,
  priceScope: "variant",
  currentCostKop: uah === null ? null : uah * 100,
  ...fields,
});
const kalyanchik = (uah, fields) => dealer("kalyanchik", uah, fields);
const storm = (uah, fields) => dealer("storm", uah, fields);
const UNREAD = { priceCheckedAt: null, priceScope: "unknown", currentCostKop: null, previousCostKop: 90000 };
const CARD = { priceScope: "card" };
const kept = (manualUah) => ({ keepCost: true, purchasePriceKop: manualUah === null ? null : manualUah * 100 });
const stock = (costUah) => ({ ...OFFER, source: "own", purchasePriceKop: costUah === null ? null : costUah * 100 });

// lines are [position, quantity, revenueKop]; every dealer offer gets a card of its own.
const group = (key, lines, offers, fields = {}) => ({
  key,
  name: `Товар ${key}`,
  lines: lines.map(([position, quantity, revenueKop]) => ({
    position,
    odId: 500 + position,
    compositeId: `line-${position}`,
    name: `Товар ${key}`,
    quantity,
    revenueKop,
  })),
  quantity: lines.reduce((sum, [, quantity]) => sum + quantity, 0),
  offers: offers.map((offer) =>
    offer.source === "own"
      ? offer
      : {
          ...offer,
          itemId: offer.itemId ?? `${offer.source}-${key}`,
          model: offer.model === null ? `M-${key}` : offer.model,
          url: offer.url ?? `${HOSTS[offer.source]}${key}/`,
        }
  ),
  referenceOffers: [],
  warnings: [],
  rejected: [],
  stock: null,
  ...fields,
});
const manualLine = ([position, quantity, revenueKop]) => ({
  position,
  odId: 500 + position,
  compositeId: `line-${position}`,
  name: "Без джерела",
  quantity,
  revenueKop,
  key: null,
  reason: "no-source",
  until: null,
  candidates: [],
  referenceOffers: [],
});

const strapiWith = () => ({ config: { get: (path, fallback) => fallback } });
const feesOf = (packingUah) => packingFees(strapiWith(), packingUah);
const KNOWN_FEES = { kalyanchik: 20, storm: 15 };
const run = (groups, packingUah = KNOWN_FEES, manual = []) => allocate({ groups, manual }, feesOf(packingUah));

const hose = (...offers) => group("hose", [[1, 1, 120000]], offers.length ? offers : [kalyanchik(900), storm(800)]);
const bowl = (...offers) => group("bowl", [[2, 1, 80000]], offers.length ? offers : [kalyanchik(500), storm(700)]);
const control = () => [hose(), bowl()];

const placed = (plan) =>
  plan && Object.fromEntries(plan.lists.flatMap((list) => list.rows.map((row) => [row.key, list.source])));
const rowsOf = (plan) => plan.lists.flatMap((list) => list.rows);
const unitsOf = (plan) =>
  rowsOf(plan)
    .flatMap((row) => row.lines.map((line) => `${line.position}x${line.quantity}`))
    .sort();
const exactly = (fields) => ({
  basis: "goodsAndPacking",
  goodsDeltaKop: null,
  packingDeltaKop: null,
  savingsKop: null,
  extraDispatches: 1,
  quality: "confirmed",
  reasons: [],
  ...fields,
});

test("procurement allocation prioritizes dispatches", async (suite) => {
  await suite.test("one dispatch goes first and the cheaper split is shown beside it", () => {
    const { primary, alternative, comparison } = run(control());

    assert.deepEqual([primary.dispatches, primary.totals.purchaseKop, primary.totals.afterPackingKop], [1, 140000, 58000]);
    assert.deepEqual(
      [alternative.dispatches, alternative.totals.purchaseKop, alternative.totals.marginPercent, alternative.totals.afterPackingKop],
      [2, 130000, 35, 66500]
    );
    assert.deepEqual([comparison.goodsDeltaKop, comparison.packingDeltaKop, comparison.savingsKop], [10000, -1500, 8500]);
    assert.deepEqual(comparison, exactly({ goodsDeltaKop: 10000, packingDeltaKop: -1500, savingsKop: 8500 }));
    assert.deepEqual(placed(primary), { hose: "kalyanchik", bowl: "kalyanchik" });
    assert.deepEqual(placed(alternative), { hose: "storm", bowl: "kalyanchik" });
    assert.deepEqual(alternative.lists.map((list) => [list.source, list.rows.length]), [["storm", 1], ["kalyanchik", 1]]);
    assert.deepEqual(Object.keys(primary), ["dispatches", "lists", "totals", "partial", "warnings"]);
    assert.deepEqual(Object.keys(primary.lists[0]), ["source", "packing", "rows", "totals", "demand"]);
    assert.deepEqual(unitsOf(primary), unitsOf(alternative));
  });

  await suite.test("an unknown packing fee of the added dispatch leaves the goods difference only", () => {
    const { primary, alternative, comparison: unknown } = run(control(), { kalyanchik: 20 });

    assert.deepEqual([unknown.basis, unknown.goodsDeltaKop, unknown.savingsKop], ["goodsOnly", 10000, null]);
    assert.deepEqual(unknown, exactly({ basis: "goodsOnly", goodsDeltaKop: 10000, reasons: ["packing-unknown"] }));
    assert.deepEqual([primary.dispatches, alternative.dispatches, alternative.totals.afterPackingKop], [1, 2, null]);
    assert.deepEqual(placed(alternative), { hose: "storm", bowl: "kalyanchik" });
  });

  await suite.test("a split that saves nothing after packing is not offered", () => {
    const tie = run(control(), { kalyanchik: 20, storm: 100 });

    assert.equal(tie.alternative, null);
    assert.equal(tie.comparison, null);
    assert.deepEqual([tie.primary.dispatches, placed(tie.primary)], [1, { hose: "kalyanchik", bowl: "kalyanchik" }]);
  });

  await suite.test("a split that loses after packing is explained and not offered", () => {
    const { primary, alternative, comparison: loss } = run(control(), { kalyanchik: 20, storm: 120 });

    assert.deepEqual([loss.goodsDeltaKop, loss.savingsKop], [10000, -2000]);
    assert.deepEqual(
      loss,
      exactly({ goodsDeltaKop: 10000, packingDeltaKop: -12000, savingsKop: -2000, reasons: ["split-loses-after-packing"] })
    );
    assert.deepEqual([alternative, loss.basis, loss.reasons], [null, "goodsAndPacking", ["split-loses-after-packing"]]);
    assert.deepEqual([primary.dispatches, primary.totals.afterPackingKop], [1, 58000]);
  });

  await suite.test("a split that is not cheaper for the goods is not mentioned", () => {
    const dearer = run([hose(kalyanchik(900), storm(950)), bowl()]);
    const equal = run([hose(kalyanchik(900), storm(900)), bowl()], { kalyanchik: 20, storm: 0 });

    assert.deepEqual([dearer.alternative, dearer.comparison, equal.alternative, equal.comparison], [null, null, null, null]);
  });

  await suite.test("the cheaper single dealer goes first whatever the supplier priority", () => {
    const { primary, alternative, comparison } = run([hose(), bowl(kalyanchik(800), storm(700))]);

    assert.deepEqual([primary.dispatches, primary.totals.purchaseKop, placed(primary)], [1, 150000, { hose: "storm", bowl: "storm" }]);
    assert.deepEqual([alternative, comparison], [null, null], "both dealers together cost 1 600");
  });

  await suite.test("single dealers are compared with packing only when both fees are known", () => {
    const even = () => [hose(kalyanchik(900), storm(900)), bowl(kalyanchik(500), storm(500))];

    assert.deepEqual(placed(run(even(), { kalyanchik: 20, storm: 15 }).primary), { hose: "storm", bowl: "storm" });
    assert.deepEqual(placed(run(even(), { kalyanchik: 20 }).primary), { hose: "kalyanchik", bowl: "kalyanchik" });
    assert.deepEqual(placed(run(even(), { kalyanchik: 20, storm: 20 }).primary), { hose: "kalyanchik", bowl: "kalyanchik" });

    const dearGoods = [hose(kalyanchik(1000), storm(1100)), bowl(kalyanchik(500), storm(500))];
    assert.deepEqual(
      placed(run(dearGoods, { kalyanchik: 500 }).primary),
      { hose: "kalyanchik", bowl: "kalyanchik" },
      "a known fee is not weighed against an unknown one"
    );
    assert.deepEqual(placed(run(dearGoods, { kalyanchik: 500, storm: 0 }).primary), { hose: "storm", bowl: "storm" });
  });

  await suite.test("equal sums follow the supplier priority and then the order lines", () => {
    const stormFirst = [hose(storm(900), kalyanchik(900)), bowl(storm(500), kalyanchik(500))];
    assert.deepEqual(placed(run(stormFirst, { kalyanchik: 20, storm: 20 }).primary), { hose: "storm", bowl: "storm" });

    const mixedOrder = [hose(storm(900), kalyanchik(900)), bowl(kalyanchik(500), storm(500))];
    assert.deepEqual(placed(run(mixedOrder, { kalyanchik: 20, storm: 20 }).primary), { hose: "storm", bowl: "storm" });

    const forced = [
      group("grip", [[1, 1, 50000]], [storm(300)]),
      group("tube", [[2, 1, 50000]], [kalyanchik(400)]),
      group("cap", [[3, 1, 50000]], [kalyanchik(200), storm(200)]),
      group("ring", [[4, 1, 50000]], [storm(100), kalyanchik(100)]),
    ];
    assert.deepEqual(placed(run(forced).primary), { grip: "storm", tube: "kalyanchik", cap: "kalyanchik", ring: "storm" });
  });

  await suite.test("the order of the groups in the input changes nothing", () => {
    const groups = () => [
      hose(),
      bowl(),
      group("cap", [[3, 2, 60000], [6, 1, 30000]], [kalyanchik(200), storm(150)]),
      group("tin", [[4, 1, 30000]], [stock(100)]),
      group("ring", [[5, 1, 20000]], [storm(100), kalyanchik(100)]),
    ];
    const expected = run(groups());

    assert.deepEqual(placed(expected.alternative), { hose: "storm", bowl: "kalyanchik", cap: "storm", tin: "own", ring: "storm" });
    for (const order of [[4, 3, 2, 1, 0], [2, 0, 4, 1, 3], [1, 4, 0, 3, 2]]) {
      const shuffled = groups();
      assert.deepEqual(run(order.map((index) => shuffled[index])), expected);
    }
  });

  await suite.test("one position at each dealer is a valid split", () => {
    const { primary, alternative, comparison } = run([hose(kalyanchik(900), storm(100)), bowl(kalyanchik(100), storm(900))]);

    assert.deepEqual([primary.dispatches, primary.totals.purchaseKop, placed(primary).hose], [1, 100000, "storm"]);
    assert.deepEqual([alternative.dispatches, alternative.totals.purchaseKop, comparison.savingsKop], [2, 20000, 78000]);
    assert.deepEqual(alternative.lists.map((list) => list.rows.length), [1, 1]);
  });
});

test("procurement allocation handles incomplete costs", async (suite) => {
  const tin = (fields) => group("tin", [[3, 1, 30000]], [stock(100)], fields);

  await suite.test("own stock is fixed and its unknown packing fee drops out of the comparison", () => {
    const mixed = run([...control(), tin()]);

    assert.deepEqual([mixed.primary.dispatches, mixed.comparison.savingsKop], [2, 8500]);
    assert.equal(mixed.primary.totals.afterPackingKop, null);
    assert.deepEqual(mixed.comparison, exactly({ goodsDeltaKop: 10000, packingDeltaKop: -1500, savingsKop: 8500 }));
    assert.deepEqual([mixed.alternative.dispatches, mixed.alternative.totals.afterPackingKop], [3, null]);
    assert.deepEqual(placed(mixed.primary), { hose: "kalyanchik", bowl: "kalyanchik", tin: "own" });
    assert.deepEqual(placed(mixed.alternative), { hose: "storm", bowl: "kalyanchik", tin: "own" });
    assert.deepEqual(
      [mixed.primary.totals.purchaseKop, mixed.primary.totals.costKop, mixed.alternative.totals.purchaseKop],
      [140000, 150000, 130000],
      "own stock is costed and never bought"
    );
    assert.deepEqual(
      [mixed.primary.totals.details.afterPackingKop.knownKop, mixed.alternative.totals.details.afterPackingKop.knownKop],
      [78000, 86500]
    );

    const even = [hose(kalyanchik(900), storm(900)), bowl(kalyanchik(500), storm(500)), tin()];
    assert.deepEqual(placed(run(even).primary), { hose: "storm", bowl: "storm", tin: "own" }, "the dealers are still weighed with their packing");
  });

  await suite.test("an own-stock cost that is missing does not hide the split", () => {
    const { primary, comparison } = run([...control(), group("tin", [[3, 1, 30000]], [stock(null)])]);

    assert.deepEqual([primary.totals.costKop, primary.totals.purchaseKop, comparison.savingsKop], [null, 140000, 8500]);
  });

  await suite.test("a shared unknown fee and a missing price do not make an incomplete split the cheapest", () => {
    const missing = run([hose(kalyanchik(900), storm(null, UNREAD)), bowl(), tin()]);

    assert.deepEqual([missing.primary.dispatches, missing.primary.totals.purchaseKop], [2, 140000]);
    assert.deepEqual([missing.alternative, missing.comparison], [null, null], "the priced split costs 1 600");

    const pricedOnly = run([hose(), bowl(kalyanchik(null, UNREAD), storm(700)), tin()]);
    assert.deepEqual(placed(pricedOnly.primary), { hose: "storm", bowl: "storm", tin: "own" }, "a priced dealer goes before a preferred one");
    assert.deepEqual([pricedOnly.primary.totals.purchaseKop, pricedOnly.alternative, pricedOnly.comparison], [150000, null, null]);
  });

  await suite.test("one dispatch stays first when only the split is priced", () => {
    const incomplete = run([hose(kalyanchik(null, UNREAD), storm(800)), bowl(kalyanchik(500))]);

    assert.deepEqual([incomplete.primary.dispatches, incomplete.comparison.savingsKop], [1, null]);
    assert.deepEqual(placed(incomplete.primary), { hose: "kalyanchik", bowl: "kalyanchik" });
    assert.deepEqual([incomplete.primary.totals.purchaseKop, incomplete.primary.totals.details.purchaseKop.knownKop], [null, 50000]);
    assert.deepEqual([incomplete.alternative.dispatches, incomplete.alternative.totals.purchaseKop], [2, 130000]);
    assert.deepEqual(
      incomplete.comparison,
      exactly({
        basis: "unavailable",
        packingDeltaKop: -1500,
        quality: "unknown",
        reasons: ["primary-price-incomplete", "price-unconfirmed"],
      })
    );
  });

  await suite.test("the known difference of the other rows is given beside a missing price", () => {
    const cup = group("cup", [[3, 1, 40000]], [kalyanchik(300), storm(250)]);
    const { primary, alternative, comparison } = run([hose(kalyanchik(null, UNREAD), storm(800)), bowl(kalyanchik(500)), cup]);

    assert.deepEqual([primary.dispatches, placed(alternative)], [1, { hose: "storm", bowl: "kalyanchik", cup: "storm" }]);
    assert.deepEqual(
      comparison,
      exactly({ basis: "partial", goodsDeltaKop: 5000, packingDeltaKop: -1500, reasons: ["primary-price-incomplete", "price-unconfirmed"] })
    );
  });

  await suite.test("a price that needs a colour is not a price", () => {
    const perColour = { priceScope: "variantRequired", currentCostKop: null };
    const { primary, comparison } = run([hose(kalyanchik(null, perColour), storm(800)), bowl(kalyanchik(500))]);

    assert.deepEqual([primary.dispatches, comparison.savingsKop, comparison.reasons], [1, null, ["primary-price-incomplete", "variant-price-required"]]);
  });

  await suite.test("without a priced variant the supplier priority decides and nothing is compared", () => {
    const blind = run([hose(kalyanchik(null, UNREAD), storm(null, UNREAD)), bowl()]);

    assert.deepEqual([blind.primary.dispatches, placed(blind.primary)], [1, { hose: "kalyanchik", bowl: "kalyanchik" }]);
    assert.deepEqual([blind.alternative, blind.comparison], [null, null]);

    const stormFirst = run([hose(storm(null, UNREAD), kalyanchik(null, UNREAD)), bowl(storm(700), kalyanchik(500))]);
    assert.deepEqual(placed(stormFirst.primary), { hose: "storm", bowl: "storm" });

    const forced = run([
      group("grip", [[1, 1, 50000]], [kalyanchik(300), storm(100)]),
      group("tube", [[2, 1, 50000]], [kalyanchik(100), storm(500)]),
      group("cap", [[3, 1, 50000]], [kalyanchik(null, UNREAD), storm(null, UNREAD)]),
      group("ring", [[4, 1, 50000]], [storm(100)]),
      group("pin", [[5, 1, 50000]], [kalyanchik(50)]),
    ]);
    assert.deepEqual(
      [forced.primary.dispatches, placed(forced.primary), forced.alternative, forced.comparison],
      [2, { grip: "kalyanchik", tube: "kalyanchik", cap: "kalyanchik", ring: "storm", pin: "kalyanchik" }, null, null],
      "a price that is unknown at either dealer leaves no sum to rank by"
    );
  });

  await suite.test("two dealers that are both needed give the cheaper covered variant", () => {
    const grip = group("grip", [[1, 1, 90000]], [kalyanchik(500)]);
    const tube = group("tube", [[2, 1, 90000]], [storm(800)]);
    const cap = group("cap", [[3, 1, 40000]], [kalyanchik(300), storm(250)]);
    const { primary, alternative, comparison } = run([grip, tube, cap]);

    assert.deepEqual([primary.dispatches, primary.totals.purchaseKop, primary.totals.packingKop], [2, 155000, 3500]);
    assert.deepEqual(placed(primary), { grip: "kalyanchik", tube: "storm", cap: "storm" });
    assert.deepEqual([alternative, comparison], [null, null]);
    assert.deepEqual(rowsOf(primary).map((row) => row.backupOffer), [null, null, null]);

    const needed = (capOffers) => [grip, tube, group("cap", [[3, 1, 40000]], capOffers)];
    const blind = allocate({ groups: needed([kalyanchik(300), storm(250)]), manual: [] }, {});
    assert.deepEqual(
      [placed(blind.primary).cap, blind.primary.totals.purchaseKop, blind.primary.totals.packingKop, blind.alternative, blind.comparison],
      ["storm", 155000, null, null, null],
      "fees that every variant pays are not needed to pick the cheaper row"
    );

    const level = needed([kalyanchik(300), storm(300)]);
    const dearStorm = { kalyanchik: 20, storm: 500 };
    assert.deepEqual(placed(run(level, dearStorm).primary).cap, "kalyanchik", "the same packing in every variant decides nothing");
    assert.deepEqual(placed(allocate({ groups: level, manual: [] }, {}).primary).cap, "kalyanchik");
    assert.deepEqual(placed(run(needed([storm(300), kalyanchik(300)]), dearStorm).primary).cap, "storm");
  });

  await suite.test("a fee paid in both variants drops out even when it is unknown", () => {
    const fees = { kalyanchik: { amountKop: null, origin: "unknown" }, storm: { amountKop: 1500, origin: "input" } };
    const { primary, alternative, comparison } = allocate({ groups: control(), manual: [] }, fees);

    assert.deepEqual([placed(primary), primary.totals.packingKop, primary.totals.afterPackingKop], [{ hose: "kalyanchik", bowl: "kalyanchik" }, null, null]);
    assert.deepEqual([alternative.dispatches, alternative.totals.purchaseKop, alternative.totals.afterPackingKop], [2, 130000, null]);
    assert.deepEqual(comparison, exactly({ goodsDeltaKop: 10000, packingDeltaKop: -1500, savingsKop: 8500 }));

    const mirrored = { kalyanchik: { amountKop: 2000, origin: "input" }, storm: { amountKop: null, origin: "unknown" } };
    const other = allocate({ groups: control(), manual: [] }, mirrored);
    assert.deepEqual(
      other.comparison,
      exactly({ basis: "goodsOnly", goodsDeltaKop: 10000, reasons: ["packing-unknown"] }),
      "the fee the split adds is the one that counts"
    );
  });

  await suite.test("an order from own stock alone is one list", () => {
    const reference = { ...kalyanchik(90), itemId: "kalyanchik-tin", reason: "own-stock", warnings: [] };
    const jar = group("jar", [[1, 2, 50000]], [stock(0)]);
    const { primary, alternative, comparison } = run([tin({ referenceOffers: [reference] }), jar]);

    assert.deepEqual([primary.dispatches, primary.lists.map((list) => list.source), alternative, comparison], [1, ["own"], null, null]);
    assert.deepEqual([primary.totals.purchaseKop, primary.totals.costKop, primary.totals.afterPackingKop], [0, 10000, null]);
    assert.deepEqual(rowsOf(primary).map((row) => [row.key, row.backupOffer, row.referenceOffers]), [
      ["jar", null, []],
      ["tin", null, [reference]],
    ]);
    assert.deepEqual(primary.lists[0].demand.map((entry) => [entry.source, entry.quantity, entry.positions, entry.warnings]), [
      ["own", 2, [1], []],
      ["own", 1, [3], []],
    ]);
  });

  await suite.test("nothing is planned without an eligible group", () => {
    const noSource = run([], KNOWN_FEES, [manualLine([1, 1, 120000])]);

    assert.equal(noSource.primary, null);
    assert.deepEqual(noSource, { primary: null, alternative: null, comparison: null });
    assert.deepEqual(run([]), { primary: null, alternative: null, comparison: null });
  });

  await suite.test("uncovered lines are set apart once for both plans", () => {
    const manual = [manualLine([3, 2, 50000])];
    const { primary, alternative, comparison } = run(control(), KNOWN_FEES, manual);

    assert.deepEqual([primary.partial, alternative.partial], [true, true]);
    assert.deepEqual([primary.totals.uncoveredRevenueKop, alternative.totals.uncoveredRevenueKop], [50000, 50000]);
    assert.deepEqual([primary.totals.revenueKop, alternative.totals.revenueKop], [200000, 200000]);
    assert.deepEqual([primary.warnings, comparison.savingsKop], [["uncovered-lines"], 8500]);
    assert.deepEqual(unitsOf(primary), ["1x1", "2x1"]);
    assert.deepEqual(unitsOf(alternative), unitsOf(primary));
  });

  await suite.test("the units to ask a dealer about follow the chosen offers only", () => {
    const blue = { option: "Синій", colorSku: "00817-B", skuStatus: "verified", model: "H-20" };
    const pair = () => [
      hose(kalyanchik(900, blue), storm(800, { model: "ST-1" })),
      bowl(kalyanchik(500, blue), storm(700, { model: "ST-2" })),
      group("cap", [[3, 1, 20000], [5, 1, 20000]], [kalyanchik(100, { model: "C-9" })]),
    ];
    const { primary, alternative } = run(pair(), { kalyanchik: 20, storm: 15 });
    const demandOf = (plan) =>
      Object.fromEntries(
        plan.lists.map((list) => [
          list.source,
          list.demand.map((entry) => [entry.source, entry.itemIds, entry.colorSku ?? entry.model, entry.quantity, entry.positions, entry.warnings]),
        ])
      );

    assert.deepEqual(placed(primary), { hose: "kalyanchik", bowl: "kalyanchik", cap: "kalyanchik" });
    assert.deepEqual(demandOf(primary), {
      kalyanchik: [
        ["kalyanchik", ["kalyanchik-hose", "kalyanchik-bowl"], "00817-B", 2, [1, 2], ["check-quantity"]],
        ["kalyanchik", ["kalyanchik-cap"], "C-9", 2, [3, 5], ["check-quantity"]],
      ],
    });
    assert.deepEqual(placed(alternative), { hose: "storm", bowl: "kalyanchik", cap: "kalyanchik" });
    assert.deepEqual(demandOf(alternative), {
      storm: [["storm", ["storm-hose"], "ST-1", 1, [1], []]],
      kalyanchik: [
        ["kalyanchik", ["kalyanchik-bowl"], "00817-B", 1, [2], []],
        ["kalyanchik", ["kalyanchik-cap"], "C-9", 2, [3, 5], ["check-quantity"]],
      ],
    });
    assert.deepEqual([primary.totals.purchaseKop, alternative.totals.purchaseKop], [160000, 150000], "two units are bought once each");
  });

  await suite.test("a kept-cost row that changes its dealer leaves only the known difference", () => {
    const grip = group("grip", [[1, 1, 120000]], [storm(800)]);
    const mix = group("mix", [[3, 1, 90000]], [kalyanchik(300, kept(600)), storm(280, kept(600))]);
    const switchedSwipe = run([grip, bowl(), mix]);

    assert.equal(switchedSwipe.comparison.basis, "partial");
    assert.deepEqual(placed(switchedSwipe.primary), { grip: "storm", bowl: "storm", mix: "storm" });
    assert.deepEqual(placed(switchedSwipe.alternative), { grip: "storm", bowl: "kalyanchik", mix: "kalyanchik" });
    assert.deepEqual(
      switchedSwipe.comparison,
      exactly({ basis: "partial", goodsDeltaKop: 20000, packingDeltaKop: -2000, reasons: ["kept-cost-source-changed"] })
    );
    assert.deepEqual(
      [switchedSwipe.primary.totals.purchaseKop, switchedSwipe.primary.totals.costKop, switchedSwipe.alternative.totals.costKop],
      [null, 210000, 190000],
      "the site price of a kept-cost brand is never a purchase"
    );
  });

  await suite.test("a kept-cost row that stays with its dealer drops out of the comparison", () => {
    const mix = group("mix", [[3, 1, 90000]], [kalyanchik(300, kept(600))]);
    const { primary, alternative, comparison } = run([...control(), mix]);

    assert.deepEqual([placed(primary).mix, placed(alternative).mix], ["kalyanchik", "kalyanchik"]);
    assert.deepEqual([primary.totals.purchaseKop, alternative.totals.purchaseKop], [null, null]);
    assert.deepEqual(comparison, exactly({ goodsDeltaKop: 10000, packingDeltaKop: -1500, savingsKop: 8500 }));
  });

  await suite.test("a cheaper site price does not move a kept-cost row", () => {
    const mix = group("mix", [[3, 1, 90000]], [kalyanchik(300, kept(600)), storm(1, kept(600))]);
    const { primary, alternative } = run([hose(kalyanchik(900)), bowl(kalyanchik(500)), mix]);

    assert.deepEqual([primary.dispatches, placed(primary).mix, alternative], [1, "kalyanchik", null]);
  });

  await suite.test("a kept-cost row without an accounting cost leaves the supplier priority", () => {
    const mix = group("mix", [[3, 1, 90000]], [kalyanchik(300, kept(null)), storm(280, kept(null))]);
    const { primary, alternative, comparison } = run([...control(), mix]);

    assert.deepEqual(placed(primary), { hose: "kalyanchik", bowl: "kalyanchik", mix: "kalyanchik" });
    assert.deepEqual([alternative, comparison], [null, null]);
  });

  await suite.test("a card price carries its estimate to the difference that rests on it", () => {
    const cardEstimate = run([hose(kalyanchik(900, CARD), storm(800)), bowl()]);

    assert.equal(cardEstimate.comparison.quality, "estimated");
    assert.deepEqual(
      cardEstimate.comparison,
      exactly({ goodsDeltaKop: 10000, packingDeltaKop: -1500, savingsKop: 8500, quality: "estimated", reasons: ["card-price"] })
    );

    const elsewhere = run([hose(), bowl(kalyanchik(500, CARD), storm(700))]);
    assert.deepEqual(
      [elsewhere.primary.totals.details.purchaseKop.quality, elsewhere.comparison.quality, elsewhere.comparison.reasons],
      ["estimated", "confirmed", []],
      "an estimate of a row that stays where it was is in both variants"
    );
  });

  await suite.test("an estimated packing fee carries its estimate to the saving", () => {
    const grip = group("grip", [[1, 1, 120000]], [storm(800)]);
    const estimated = allocate({ groups: [grip, bowl()], manual: [] }, feesOf({ storm: 15 }));

    assert.deepEqual(placed(estimated.primary), { grip: "storm", bowl: "storm" });
    assert.deepEqual(
      estimated.comparison,
      exactly({ goodsDeltaKop: 20000, packingDeltaKop: -2000, savingsKop: 18000, quality: "estimated", reasons: ["packing-estimate"] })
    );

    const kept20 = run(control(), { storm: 15 });
    assert.deepEqual([kept20.comparison.quality, kept20.comparison.reasons], ["confirmed", []], "the fee of the dealer in both variants drops out");
  });

  await suite.test("sums beyond safe integers are unknown, never rounded", () => {
    const huge = 80000000000000;
    const vast = [
      group("hose", [[1, 1, 120000]], [kalyanchik(huge), storm(1)]),
      group("bowl", [[2, 1, 80000]], [kalyanchik(huge), storm(null, UNREAD)]),
    ];
    const { primary, alternative, comparison } = run(vast);

    assert.deepEqual([primary.dispatches, primary.totals.purchaseKop, placed(primary)], [1, null, { hose: "kalyanchik", bowl: "kalyanchik" }]);
    assert.deepEqual([alternative.dispatches, alternative.totals.purchaseKop], [2, huge * 100 + 100]);
    assert.deepEqual(
      comparison,
      exactly({ basis: "partial", goodsDeltaKop: huge * 100 - 100, packingDeltaKop: -1500, reasons: ["primary-price-incomplete"] })
    );

    const unit = Number.MAX_SAFE_INTEGER;
    const overflow = run([
      group("hose", [[1, 2, 120000]], [kalyanchik(null, { currentCostKop: unit }), storm(800)]),
      group("bowl", [[2, 1, 80000]], [kalyanchik(500)]),
    ]);
    assert.deepEqual([overflow.primary.dispatches, overflow.comparison.basis, overflow.comparison.savingsKop], [1, "unavailable", null]);
    assert.deepEqual(overflow.comparison.reasons, ["primary-price-incomplete", "amount-out-of-range"]);
  });

  await suite.test("known amounts are weighed exactly when their sum is beyond safe integers", () => {
    const tip = (...offers) => [group("tip", [[1, 1, 120000]], offers)];
    const feeUah = 90071992547409;
    const dearPacking = run(tip(kalyanchik(1), storm(2)), { kalyanchik: feeUah, storm: 0 });
    assert.deepEqual(
      [placed(dearPacking.primary), dearPacking.primary.totals.purchaseKop, dearPacking.primary.totals.packingKop],
      [{ tip: "storm" }, 200, 0],
      "a known fee is counted even when goods with it are out of range"
    );
    assert.deepEqual(placed(run(tip(kalyanchik(1), storm(2)), { kalyanchik: feeUah - 1, storm: 0 }).primary), { tip: "storm" });
    assert.deepEqual(placed(run(tip(storm(1), kalyanchik(2)), { kalyanchik: 0, storm: feeUah }).primary), { tip: "kalyanchik" });

    const [dear, less] = [46000000000000, 45500000000000];
    const pair = (first = dear, second = less) => [hose(kalyanchik(first), storm(second)), bowl(kalyanchik(first), storm(second))];
    const both = run(pair(), { kalyanchik: 0, storm: 0 });
    assert.deepEqual([both.primary.dispatches, placed(both.primary)], [1, { hose: "storm", bowl: "storm" }]);
    assert.deepEqual(rowsOf(both.primary).map((row) => row.offer.purchaseKop), [less * 100, less * 100]);
    assert.deepEqual(
      [both.primary.totals.purchaseKop, both.primary.totals.afterPackingKop, both.primary.totals.details.purchaseKop.missing.map((entry) => entry.reason)],
      [null, null, ["amount-out-of-range"]],
      "the total stays unknown to the reader"
    );
    assert.deepEqual([both.alternative, both.comparison], [null, null]);
    assert.doesNotThrow(() => JSON.stringify(both));

    assert.deepEqual(placed(run(pair(), { kalyanchik: 20 }).primary), { hose: "storm", bowl: "storm" }, "an unknown fee leaves the goods, weighed exactly");
    assert.deepEqual(placed(run(pair(dear, dear), { kalyanchik: 0, storm: 0 }).primary), { hose: "kalyanchik", bowl: "kalyanchik" });
    assert.deepEqual(placed(run(pair(dear, dear), { kalyanchik: 1, storm: 0 }).primary), { hose: "storm", bowl: "storm" });

    const needed = run([
      group("grip", [[1, 1, 50000]], [kalyanchik(dear)]),
      group("tube", [[2, 1, 50000]], [storm(dear)]),
      group("cap", [[3, 1, 50000]], [kalyanchik(dear), storm(less)]),
    ]);
    assert.deepEqual(
      [needed.primary.dispatches, placed(needed.primary).cap, needed.primary.totals.purchaseKop, needed.alternative],
      [2, "storm", null, null]
    );

    const unit = Number.MAX_SAFE_INTEGER;
    const rows = run([group("hose", [[1, 2, 120000]], [kalyanchik(null, { currentCostKop: unit }), storm(null, { currentCostKop: unit - 1 })])]);
    assert.deepEqual(
      [placed(rows.primary), ...rowsOf(rows.primary).map((row) => [row.offer.costKop, row.offer.reason])],
      [{ hose: "storm" }, [null, "amount-out-of-range"]]
    );

    const unread = run([hose(kalyanchik(null, UNREAD), storm(dear)), bowl(kalyanchik(null, UNREAD), storm(dear))]);
    assert.deepEqual(
      [placed(unread.primary), unread.primary.totals.purchaseKop, unread.alternative, unread.comparison],
      [{ hose: "storm", bowl: "storm" }, null, null, null],
      "a price that was not read is unknown, a sum out of range is not"
    );
  });

  await suite.test("repeated lines are weighed by their exact quantities, not by a rounded sum", () => {
    const most = Number.MAX_SAFE_INTEGER;
    const repeated = (first, second) => [
      group("hose", [[1, most, 0], [2, 2, 0]], [kalyanchik(first), storm(second)]),
      group("bowl", [[3, most, 0]], [kalyanchik(second), storm(first)]),
    ];
    assert.equal(repeated(1, 2)[0].quantity, 2 ** 53, "the sum of the group has already lost a unit");

    const cheaper = run(repeated(1, 2), { kalyanchik: 1.5, storm: 0 });
    assert.deepEqual(
      [cheaper.primary.dispatches, placed(cheaper.primary)],
      [1, { hose: "kalyanchik", bowl: "kalyanchik" }],
      "Kalyanchik costs 50 kopecks less with its packing"
    );
    assert.deepEqual(
      [cheaper.primary.totals.purchaseKop, cheaper.primary.totals.afterPackingKop, cheaper.alternative, cheaper.comparison],
      [null, null, null, null],
      "the totals stay unknown to the reader"
    );
    assert.deepEqual(rowsOf(cheaper.primary).map((row) => [row.offer.purchaseKop, row.offer.reason]), [
      [null, "amount-out-of-range"],
      [null, "amount-out-of-range"],
    ]);
    assert.doesNotThrow(() => JSON.stringify(cheaper));

    assert.deepEqual(placed(run(repeated(2, 1), { kalyanchik: 0, storm: 1.5 }).primary), { hose: "storm", bowl: "storm" });
    assert.deepEqual(placed(run(repeated(1, 2), { kalyanchik: 2, storm: 0 }).primary), { hose: "kalyanchik", bowl: "kalyanchik" }, "an exact tie");
    assert.deepEqual(placed(run(repeated(1, 2), { kalyanchik: 2.01, storm: 0 }).primary), { hose: "storm", bowl: "storm" });
  });

  await suite.test("a group without an offer is refused", () => {
    assert.throws(() => run([hose(), { ...bowl(), offers: [] }]), TypeError);
  });
});

test("procurement allocation leaves the packing the buyer paid out of the choice", async (suite) => {
  const sold = () => [group("hose", [[1, 1, 12000]], [kalyanchik(900), storm(800)]), group("bowl", [[2, 1, 18000]], [kalyanchik(500), storm(700)])];
  const paid = (groups, packingUah = KNOWN_FEES, manual = [], buyerPackingKop = 2000) =>
    allocate({ groups, manual, buyerPackingKop }, feesOf(packingUah));
  const withoutAfter = (plan) => {
    if (!plan) return plan;
    const { afterPackingKop, details: { afterPackingKop: detail, ...details }, ...sums } = plan.totals;
    return { ...plan, totals: { ...sums, details } };
  };
  const chosen = ({ primary, alternative, comparison }) => [withoutAfter(primary), withoutAfter(alternative), comparison];

  await suite.test("both variants add it once and the saving of the split stays", () => {
    const plain = run(sold());
    const { primary, alternative, comparison } = paid(sold());

    assert.deepEqual([primary.dispatches, primary.totals.revenueKop, primary.totals.purchaseKop, primary.totals.marginKop], [1, 30000, 140000, -110000]);
    assert.deepEqual([primary.totals.packingKop, primary.totals.afterPackingKop], [2000, -110000]);
    assert.deepEqual([alternative.dispatches, alternative.totals.marginKop, alternative.totals.packingKop, alternative.totals.afterPackingKop], [2, -100000, 3500, -101500]);
    assert.deepEqual(comparison, exactly({ goodsDeltaKop: 10000, packingDeltaKop: -1500, savingsKop: 8500 }));
    assert.deepEqual([plain.primary.totals.afterPackingKop, plain.alternative.totals.afterPackingKop], [-112000, -103500]);
    assert.deepEqual(chosen(paid(sold())), chosen(plain), "sources, rows, demand, backups and the difference are the same");
  });

  await suite.test("no amount of it moves a row, adds a dispatch or changes a difference", () => {
    const cases = [
      [sold(), KNOWN_FEES, []],
      [sold(), { kalyanchik: 20 }, []],
      [sold(), { kalyanchik: 20, storm: 120 }, []],
      [[group("hose", [[1, 1, 12000]], [storm(800)]), group("bowl", [[2, 1, 18000]], [kalyanchik(500)])], KNOWN_FEES, []],
      [[group("bowl", [[2, 1, 18000]], [kalyanchik(500), storm(700)])], KNOWN_FEES, [manualLine([1, 1, 12000])]],
      [[group("hose", [[1, 1, 12000]], [kalyanchik(900, UNREAD), storm(800)]), group("bowl", [[2, 1, 18000]], [kalyanchik(500), storm(700)])], KNOWN_FEES, []],
    ];
    for (const [index, [groups, packingUah, manual]] of cases.entries()) {
      const plain = run(groups, packingUah, manual);
      for (const amount of [0, 1, 2000, 100000000]) {
        assert.deepEqual(chosen(paid(groups, packingUah, manual, amount)), chosen(plain), `case ${index}, ${amount}`);
      }
      assert.deepEqual(paid(groups, packingUah, manual, 0), plain, `case ${index}`);
    }
  });

  await suite.test("another dealer and an unknown fee keep the same payment", () => {
    const stormOnly = [group("hose", [[1, 1, 12000]], [storm(800)]), group("bowl", [[2, 1, 18000]], [storm(700)])];
    const known = paid(stormOnly).primary;
    const unknown = paid(stormOnly, { kalyanchik: 20 }).primary;

    assert.deepEqual([known.dispatches, known.totals.marginKop, known.totals.packingKop, known.totals.afterPackingKop], [1, -120000, 1500, -119500]);
    assert.deepEqual([unknown.totals.marginKop, unknown.totals.packingKop, unknown.totals.afterPackingKop], [-120000, null, null]);
  });

  await suite.test("a partial variant leaves it out and nothing to allocate has no variant", () => {
    const manual = [manualLine([1, 1, 12000])];
    const groups = [group("bowl", [[2, 1, 18000]], [kalyanchik(500)])];
    const { primary, alternative, comparison } = paid(groups, KNOWN_FEES, manual);

    assert.deepEqual([primary.partial, primary.totals.revenueKop, primary.totals.marginKop, primary.totals.packingKop], [true, 18000, -32000, 2000]);
    assert.deepEqual([primary.totals.afterPackingKop, primary.totals.uncoveredRevenueKop], [-34000, 12000]);
    assert.deepEqual([alternative, comparison], [null, null]);
    assert.deepEqual(paid(groups, KNOWN_FEES, manual), run(groups, KNOWN_FEES, manual));
    assert.deepEqual(paid([], KNOWN_FEES, [...manual, manualLine([2, 1, 18000])]), { primary: null, alternative: null, comparison: null });
  });
});

test("procurement allocation keeps fallback offers out of totals", async (suite) => {
  await suite.test("each row of the primary purchase shows the offer of the second dealer", () => {
    const groups = control();
    const { primary, alternative } = run(groups);
    const rows = rowsOf(primary);

    assert.deepEqual(rows.map((r) => r.backupOffer.unitCostKop), [80000, 70000]);
    assert.equal(primary.totals.purchaseKop, 140000);
    assert.deepEqual([primary.dispatches, primary.lists.map((list) => list.source)], [1, ["kalyanchik"]]);
    assert.deepEqual(
      rows.map(({ backupOffer: b }) => [b.source, b.quality, b.checkedAt, b.priceCheckedAt, b.url, b.itemId]),
      [
        ["storm", "confirmed", SEEN, READ, `${HOSTS.storm}hose/`, "storm-hose"],
        ["storm", "confirmed", SEEN, READ, `${HOSTS.storm}bowl/`, "storm-bowl"],
      ]
    );
    assert.deepEqual(rows.map((row) => row.offer.source), ["kalyanchik", "kalyanchik"]);
    assert.deepEqual(primary.lists[0].demand.map((entry) => [entry.source, entry.itemIds]), [
      ["kalyanchik", ["kalyanchik-hose"]],
      ["kalyanchik", ["kalyanchik-bowl"]],
    ]);
    assert.deepEqual(rowsOf(alternative).map((row) => row.backupOffer), [null, null], "a split already uses both dealers");
    assert.deepEqual([groups[0].offers.length, groups[0].offers[1].unitCostKop], [2, undefined], "the resolved offers are left as they were");
  });

  await suite.test("the second dealer stays a reference when it is the dearer or the cheaper one", () => {
    const { primary, alternative, comparison } = run([hose(kalyanchik(900), storm(700)), bowl(kalyanchik(500), storm(750))]);

    assert.deepEqual([placed(primary), primary.totals.purchaseKop], [{ hose: "kalyanchik", bowl: "kalyanchik" }, 140000]);
    assert.deepEqual(rowsOf(primary).map((row) => row.backupOffer.unitCostKop), [70000, 75000]);
    assert.deepEqual([alternative.totals.purchaseKop, comparison.savingsKop], [120000, 18500]);
  });

  await suite.test("a second offer keeps its own colour and its marks", () => {
    const blue = { option: "Синій", colorSku: "00817-B", skuStatus: "verified", model: "H-20" };
    const { primary } = run([hose(storm(800), kalyanchik(900, { ...blue, ...CARD })), bowl(storm(700), kalyanchik(null, UNREAD))]);

    assert.deepEqual(placed(primary), { hose: "storm", bowl: "storm" });
    assert.deepEqual(
      rowsOf(primary).map(({ backupOffer: b }) => [b.source, b.option, b.colorSku, b.unitCostKop, b.quality, b.reason]),
      [
        ["kalyanchik", "Синій", "00817-B", 90000, "estimated", "card-price"],
        ["kalyanchik", null, null, null, "unknown", "price-unconfirmed"],
      ]
    );
    assert.equal(primary.totals.purchaseKop, 150000);
  });

  await suite.test("no second offer is made up when the other dealer cannot ship everything", () => {
    const { primary } = run([hose(), bowl(kalyanchik(500))]);

    assert.deepEqual(placed(primary), { hose: "kalyanchik", bowl: "kalyanchik" });
    assert.deepEqual(rowsOf(primary).map((row) => row.backupOffer), [null, null]);
  });

  await suite.test("own stock shows its dealer offers apart from the allocation", () => {
    const stormCard = { ...storm(90), itemId: "storm-tin", reason: "own-stock", warnings: [] };
    const reportCard = { ...storm(450), itemId: "storm-report", reason: "supplier-report-mode", warnings: [] };
    const tin = group("tin", [[3, 1, 30000]], [stock(100)], { referenceOffers: [stormCard] });
    const { primary, alternative } = run([hose(), group("bowl", [[2, 1, 80000]], [kalyanchik(500), storm(700)], { referenceOffers: [reportCard] }), tin]);

    assert.deepEqual(primary.lists.map((list) => [list.source, list.rows.map((row) => row.key)]), [
      ["kalyanchik", ["hose", "bowl"]],
      ["own", ["tin"]],
    ]);
    assert.deepEqual(rowsOf(primary).map((row) => [row.key, row.backupOffer?.unitCostKop ?? null, row.referenceOffers]), [
      ["hose", 80000, []],
      ["bowl", 70000, [reportCard]],
      ["tin", null, [stormCard]],
    ]);
    assert.deepEqual([primary.dispatches, primary.totals.purchaseKop, primary.totals.costKop], [2, 140000, 150000]);
    assert.deepEqual(rowsOf(alternative).map((row) => row.referenceOffers), [[], [reportCard], [stormCard]]);
    assert.deepEqual(
      [...primary.lists, ...alternative.lists].flatMap((list) => list.demand.flatMap((entry) => entry.itemIds)).filter((id) => /tin|report/.test(id)),
      []
    );
  });
});

test("procurement allocation ranks without a price that no assignment can avoid", async (suite) => {
  const cap = (...offers) => group("cap", [[3, 1, 40000]], offers);
  const unread = () => cap(kalyanchik(null, UNREAD));
  const SUMS = ["purchaseKop", "costKop", "marginKop", "marginPercent", "afterPackingKop"];
  const sums = (plan) => SUMS.map((name) => plan.totals[name]);
  const missing = (plan, name = "purchaseKop") => plan.totals.details[name].missing.map((entry) => [entry.source, entry.key, entry.positions, entry.reason]);
  const shape = ({ primary, alternative, comparison }) => ({ primary: placed(primary), alternative: placed(alternative), comparison });

  await suite.test("the confirmed saving of the other rows survives and every sum stays unknown", () => {
    const { primary, alternative, comparison } = run([...control(), unread()]);

    assert.deepEqual([primary.dispatches, placed(primary)], [1, { hose: "kalyanchik", bowl: "kalyanchik", cap: "kalyanchik" }]);
    assert.deepEqual([alternative?.dispatches, placed(alternative)], [2, { hose: "storm", bowl: "kalyanchik", cap: "kalyanchik" }]);
    assert.deepEqual(comparison, exactly({ goodsDeltaKop: 10000, packingDeltaKop: -1500, savingsKop: 8500 }));
    for (const plan of [primary, alternative]) {
      assert.deepEqual(sums(plan), [null, null, null, null, null], "what is paid for the row is as unknown as before");
      for (const name of SUMS) assert.deepEqual(missing(plan, name), [["kalyanchik", "cap", [3], "price-unconfirmed"]], name);
      assert.ok(plan.warnings.includes("purchase-unknown") && plan.warnings.includes("cost-unknown"));
      const row = rowsOf(plan).find((entry) => entry.key === "cap");
      assert.deepEqual(
        [row.offer.unitCostKop, row.offer.purchaseKop, row.offer.costKop, row.offer.quality, row.offer.reason, row.offer.previousCostKop, row.marginKop],
        [null, null, null, "unknown", "price-unconfirmed", 90000, null]
      );
    }
    assert.deepEqual(
      [primary, alternative].map((plan) => ["purchaseKop", "afterPackingKop"].map((name) => plan.totals.details[name].knownKop)),
      [[140000, 58000], [130000, 66500]],
      "the known part of each variant is the control example"
    );
    assert.deepEqual(alternative.lists.map((list) => [list.source, list.rows.map((row) => row.key)]), [["storm", ["hose"]], ["kalyanchik", ["bowl", "cap"]]]);
    assert.deepEqual(unitsOf(alternative), unitsOf(primary));
  });

  await suite.test("the variants are picked and compared as with any known price of that row", () => {
    const feeSets = [KNOWN_FEES, { kalyanchik: 20 }, { storm: 15 }, {}, { kalyanchik: 20, storm: 100 }, { kalyanchik: 20, storm: 120 }, { kalyanchik: 0, storm: 0.5 }];
    const orders = [
      (fixed) => [...control(), cap(fixed)],
      (fixed) => [cap(fixed), ...control()],
      (fixed) => [...control(), group("cap", [[3, 2, 40000], [4, 1, 20000]], [fixed])],
      (fixed) => [...control(), cap(fixed), group("ring", [[4, 1, 50000]], [storm(100)])],
      (fixed) => [hose(kalyanchik(900, CARD), storm(800)), bowl(), cap(fixed)],
      (fixed) => [...control(), cap(fixed), group("tin", [[4, 1, 30000]], [stock(100)])],
    ];
    for (const [index, order] of orders.entries()) {
      for (const packingUah of feeSets) {
        const context = JSON.stringify({ index, packingUah });
        const unknown = run(order(kalyanchik(null, UNREAD)), packingUah);
        for (const uah of [1, 123, 100000]) assert.deepEqual(shape(unknown), shape(run(order(kalyanchik(uah)), packingUah)), context);
        assert.deepEqual(sums(unknown.primary), [null, null, null, null, null], context);
      }
    }
  });

  await suite.test("a tie, a loss and an unknown packing fee are told as for priced rows", () => {
    const tie = run([...control(), unread()], { kalyanchik: 20, storm: 100 });
    assert.deepEqual([tie.primary.dispatches, tie.alternative, tie.comparison], [1, null, null]);

    const loss = run([...control(), unread()], { kalyanchik: 20, storm: 120 });
    assert.deepEqual([loss.primary.dispatches, loss.alternative], [1, null]);
    assert.deepEqual(loss.comparison, exactly({ goodsDeltaKop: 10000, packingDeltaKop: -12000, savingsKop: -2000, reasons: ["split-loses-after-packing"] }));

    const unknownFee = run([...control(), unread()], { kalyanchik: 20 });
    assert.deepEqual(placed(unknownFee.alternative), { hose: "storm", bowl: "kalyanchik", cap: "kalyanchik" });
    assert.deepEqual(unknownFee.comparison, exactly({ basis: "goodsOnly", goodsDeltaKop: 10000, reasons: ["packing-unknown"] }));
  });

  await suite.test("when both dealers are needed the rows that can move go to the cheaper one", () => {
    const ring = group("ring", [[4, 1, 50000]], [storm(100)]);
    const { primary, alternative, comparison } = run([...control(), unread(), ring]);

    assert.deepEqual([primary.dispatches, placed(primary)], [2, { hose: "storm", bowl: "kalyanchik", cap: "kalyanchik", ring: "storm" }]);
    assert.deepEqual([alternative, comparison], [null, null]);
    assert.deepEqual([primary.totals.purchaseKop, primary.totals.details.purchaseKop.knownKop, missing(primary)], [null, 140000, [["kalyanchik", "cap", [3], "price-unconfirmed"]]]);

    const bothUnread = run([...control(), unread(), group("ring", [[4, 1, 50000]], [storm(null, UNREAD)])]);
    assert.deepEqual(placed(bothUnread.primary), { hose: "storm", bowl: "kalyanchik", cap: "kalyanchik", ring: "storm" }, "one such row at each dealer");
    assert.deepEqual(missing(bothUnread.primary), [["storm", "ring", [4], "price-unconfirmed"], ["kalyanchik", "cap", [3], "price-unconfirmed"]]);
  });

  await suite.test("a price missing at one of several dealers of a row is no common term and gives no saving", () => {
    const pin = group("pin", [[4, 1, 20000]], [kalyanchik(50)]);
    const movable = run([...control(), cap(kalyanchik(null, UNREAD), storm(300)), pin]);

    assert.deepEqual([movable.primary.dispatches, placed(movable.primary)], [1, { hose: "kalyanchik", bowl: "kalyanchik", cap: "kalyanchik", pin: "kalyanchik" }]);
    assert.deepEqual(placed(movable.alternative), { hose: "storm", bowl: "kalyanchik", cap: "storm", pin: "kalyanchik" });
    assert.deepEqual(
      movable.comparison,
      exactly({ basis: "partial", goodsDeltaKop: 10000, packingDeltaKop: -1500, reasons: ["primary-price-incomplete", "price-unconfirmed"] }),
      "the row without a price changes its dealer, so the whole difference is not known"
    );

    const nowhere = run([...control(), cap(kalyanchik(null, UNREAD), storm(null, UNREAD))]);
    assert.deepEqual([placed(nowhere.primary), nowhere.alternative, nowhere.comparison], [{ hose: "kalyanchik", bowl: "kalyanchik", cap: "kalyanchik" }, null, null]);

    const perColour = run([...control(), cap(kalyanchik(null, { priceScope: "variantRequired", currentCostKop: null }), storm(null, UNREAD))]);
    assert.deepEqual([perColour.alternative, perColour.comparison], [null, null], "two offers of one row are a choice whatever their reasons");
  });

  await suite.test("estimates of the rows that move keep their marks", () => {
    const card = run([hose(kalyanchik(900, CARD), storm(800)), bowl(), unread()]);
    assert.deepEqual(card.comparison, exactly({ goodsDeltaKop: 10000, packingDeltaKop: -1500, savingsKop: 8500, quality: "estimated", reasons: ["card-price"] }));

    const fees = { kalyanchik: { amountKop: 2000, origin: "input" }, storm: { amountKop: 1500, origin: "reportEstimate" } };
    const estimatedFee = allocate({ groups: [...control(), unread()], manual: [] }, fees);
    assert.deepEqual(
      estimatedFee.comparison,
      exactly({ goodsDeltaKop: 10000, packingDeltaKop: -1500, savingsKop: 8500, quality: "estimated", reasons: ["packing-estimate"] })
    );
  });

  await suite.test("a kept-cost row with one dealer and no accounting cost drops out the same way", () => {
    const mix = (...offers) => group("mix", [[3, 1, 90000]], offers);
    const { primary, alternative, comparison } = run([...control(), mix(kalyanchik(300, kept(null)))]);

    assert.deepEqual([placed(primary).mix, placed(alternative)?.mix], ["kalyanchik", "kalyanchik"]);
    assert.deepEqual(comparison, exactly({ goodsDeltaKop: 10000, packingDeltaKop: -1500, savingsKop: 8500 }));
    assert.deepEqual([primary.totals.purchaseKop, primary.totals.costKop, alternative.totals.costKop], [null, null, null]);
    assert.deepEqual(missing(primary, "costKop").map(([source, key]) => [source, key]), [["kalyanchik", "mix"]]);

    const twoDealers = run([...control(), mix(kalyanchik(300, kept(null)), storm(280, kept(null)))]);
    assert.deepEqual([twoDealers.alternative, twoDealers.comparison], [null, null], "with two dealers the supplier priority still decides");
  });

  await suite.test("an amount that is known and beyond safe integers is not dropped", () => {
    const huge = Math.floor(Number.MAX_SAFE_INTEGER / 100);
    const beyond = run([...control(), group("cap", [[3, 2, 40000]], [kalyanchik(huge)])]);

    assert.deepEqual([beyond.primary.dispatches, beyond.alternative, beyond.comparison], [1, null, null]);
    assert.deepEqual(rowsOf(beyond.primary).find((row) => row.key === "cap").offer.reason, "amount-out-of-range");
  });
});

// Independent check: every assignment of a small order is listed and the variants are picked from the raw numbers.
// A quarter of the orders has a made-up third dealer, so that several wider variants are ranked as well.
const SOURCES = ["own", "storm", "kalyanchik", "depot"];
const random = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = (next, values) => values[Math.floor(next() * values.length)];
const shuffle = (next, values) => {
  const turned = [...values];
  for (let at = turned.length - 1; at > 0; at -= 1) {
    const other = Math.floor(next() * (at + 1));
    [turned[at], turned[other]] = [turned[other], turned[at]];
  }
  return turned;
};
const unpricedKeys = (plan) => rowsOf(plan).filter((row) => row.offer.source !== "own" && row.offer.costKop === null).map((row) => row.key);
const pricedThroughout = (plan) => unpricedKeys(plan).length === 0;

const drawCase = (next) => {
  const size = 1 + Math.floor(next() * 5);
  const dealers = shuffle(next, next() < 0.25 ? ["kalyanchik", "storm", "depot"] : ["kalyanchik", "storm"]);
  const groups = Array.from({ length: size }, (_, index) => {
    const quantity = pick(next, [1, 1, 1, 2]);
    const base = { key: `p${index}`, position: index + 1, quantity };
    if (next() < 0.12) return { ...base, offers: [{ source: "own", kind: "own", unit: pick(next, [null, 0, 5000]) }] };
    const swipe = next() < 0.15;
    const manual = pick(next, [null, 30000, 30000]);
    const offerOf = (source) => {
      if (swipe) return { source, kind: "kept", unit: manual, site: pick(next, [10000, 20000]) };
      const kind = pick(next, ["variant", "variant", "variant", "variant", "card", "unknown"]);
      return { source, kind, unit: kind === "unknown" ? null : pick(next, [10000, 20000, 20000, 30000]) };
    };
    const able = dealers.filter(() => next() < 0.7);
    const available = able.length > 0 ? able : [pick(next, dealers)];
    return { ...base, offers: (next() < 0.1 ? shuffle(next, available) : available).map(offerOf) };
  });
  const feeOf = () => pick(next, [null, 0, 1000, 2000, 10000, 25000]);
  return { groups, fees: Object.fromEntries(SOURCES.map((source) => [source, feeOf()])), estimatedFee: next() < 0.3 };
};

const buildCase = ({ groups, fees, estimatedFee }) => {
  const offerOf = ({ source, kind, unit, site }) => {
    if (kind === "own") return stock(unit === null ? null : unit / 100);
    if (kind === "kept") return dealer(source, site / 100, kept(unit === null ? null : unit / 100));
    if (kind === "unknown") return dealer(source, null, UNREAD);
    return dealer(source, unit / 100, kind === "card" ? CARD : {});
  };
  const feeOf = (source) => {
    if (fees[source] === null) return { amountKop: null, origin: "unknown" };
    return { amountKop: fees[source], origin: estimatedFee && source === "kalyanchik" ? "reportEstimate" : "input" };
  };
  return {
    groups: groups.map((entry) => group(entry.key, [[entry.position, entry.quantity, 100000]], entry.offers.map(offerOf))),
    fees: Object.fromEntries(SOURCES.map((source) => [source, feeOf(source)])),
  };
};

const expectedOf = ({ groups, fees }) => {
  const paidOf = ({ kind, unit }, quantity) => (kind === "own" ? 0 : kind === "variant" || kind === "card" ? unit * quantity : null);
  const rankedOf = (offer, quantity) => (offer.kind === "kept" ? (offer.unit === null ? null : offer.unit * quantity) : paidOf(offer, quantity));
  const assignments = groups.reduce((all, entry) => all.flatMap((picks) => entry.offers.map((_, index) => [...picks, index])), [[]]);
  // A row that every assignment buys from one offer costs the same in all of them, known or not, like a fee they all pay.
  const everywhere = groups.map((_, at) => assignments.every((picks) => picks[at] === assignments[0][at]));
  const variants = assignments.map((picks) => {
    const offers = picks.map((index, at) => groups[at].offers[index]);
    const ranked = offers.map((offer, at) => rankedOf(offer, groups[at].quantity));
    return {
      picks,
      offers,
      sources: SOURCES.filter((source) => offers.some((offer) => offer.source === source)),
      goods: ranked.some((kop, at) => kop === null && !everywhere[at]) ? null : ranked.reduce((sum, kop) => sum + (kop ?? 0), 0),
    };
  });
  const byPicks = (a, b) => {
    const at = a.picks.findIndex((index, position) => index !== b.picks[position]);
    return at < 0 ? 0 : a.picks[at] - b.picks[at];
  };
  const cheapest = (set) => {
    const priced = set.filter((variant) => variant.goods !== null);
    if (priced.length === 0) return [...set].sort(byPicks)[0];
    const shared = SOURCES.filter((source) => priced.every((variant) => variant.sources.includes(source)));
    const feesOfVariant = (variant) => variant.sources.filter((source) => !shared.includes(source)).map((source) => fees[source]);
    const withPacking = priced.every((variant) => !feesOfVariant(variant).includes(null));
    const amount = (variant) => variant.goods + (withPacking ? feesOfVariant(variant).reduce((sum, kop) => sum + kop, 0) : 0);
    return [...priced].sort((a, b) => amount(a) - amount(b) || a.sources.length - b.sources.length || byPicks(a, b))[0];
  };
  const fewest = Math.min(...variants.map((variant) => variant.sources.length));
  const primary = cheapest(variants.filter((variant) => variant.sources.length === fewest));
  const placedOf = (variant) => Object.fromEntries(variant.offers.map((offer, at) => [groups[at].key, offer.source]));
  const none = { primary: placedOf(primary), alternative: null, comparison: null };
  const wider = variants.filter((variant) => variant.goods !== null && variant.sources.length > fewest);
  if (wider.length === 0) return none;
  const split = cheapest(wider);

  let known = 0;
  let open = primary.goods === null;
  let goods = 0;
  primary.offers.forEach((from, at) => {
    const to = split.offers[at];
    if (from === to) return;
    const [paid, taken] = [paidOf(from, groups[at].quantity), paidOf(to, groups[at].quantity)];
    if (paid === null || taken === null) open = true;
    else {
      known += 1;
      goods += paid - taken;
    }
  });
  const added = split.sources.filter((source) => !primary.sources.includes(source)).map((source) => fees[source]);
  const dropped = primary.sources.filter((source) => !split.sources.includes(source)).map((source) => fees[source]);
  const packing = [...added, ...dropped].includes(null)
    ? null
    : dropped.reduce((sum, kop) => sum + kop, 0) - added.reduce((sum, kop) => sum + kop, 0);
  const savings = open || packing === null ? null : goods + packing;
  const comparison = {
    basis: open ? (known > 0 ? "partial" : "unavailable") : packing === null ? "goodsOnly" : "goodsAndPacking",
    goodsDeltaKop: !open || known > 0 ? goods : null,
    packingDeltaKop: packing,
    savingsKop: savings,
    extraDispatches: split.sources.length - primary.sources.length,
  };
  if (primary.goods === null) return { ...none, alternative: placedOf(split), comparison };
  if (comparison.goodsDeltaKop === null || comparison.goodsDeltaKop <= 0 || savings === 0) return none;
  return { ...none, alternative: savings !== null && savings < 0 ? null : placedOf(split), comparison };
};

test("procurement allocation matches exhaustive assignments", () => {
  const next = random(20261228);
  const seen = { cases: 0, alternatives: 0, bases: new Set(), losses: 0, incomplete: 0, sizes: new Set(), unavoidable: 0, savedBeside: 0, lostBeside: 0, movedBeside: 0 };
  const unknownOf = ({ kind, unit }) => kind === "unknown" || (kind === "kept" && unit === null);
  for (let round = 0; round < 3000; round += 1) {
    const drawn = drawCase(next);
    const expected = expectedOf(drawn);
    const { groups, fees } = buildCase(drawn);
    const actual = allocate({ groups, manual: [] }, fees);
    const context = JSON.stringify(drawn);
    const { basis, goodsDeltaKop, packingDeltaKop, savingsKop, extraDispatches } = actual.comparison ?? {};
    const unavoidable = drawn.groups.filter((entry) => entry.offers.length === 1 && unknownOf(entry.offers[0])).map((entry) => entry.key);

    assert.deepEqual(placed(actual.primary), expected.primary, context);
    assert.deepEqual(placed(actual.alternative), expected.alternative, context);
    assert.deepEqual(
      actual.comparison && { basis, goodsDeltaKop, packingDeltaKop, savingsKop, extraDispatches },
      expected.comparison,
      context
    );
    assert.equal(actual.primary.dispatches, new Set(Object.values(expected.primary)).size, context);
    if (actual.alternative) {
      assert.deepEqual(unitsOf(actual.alternative), unitsOf(actual.primary), context);
      assert.ok(actual.alternative.dispatches > actual.primary.dispatches, context);
      assert.deepEqual(unpricedKeys(actual.alternative).filter((key) => !unavoidable.includes(key)), [], context);
    }
    // Any known price in place of one no assignment can avoid gives the same variants and the same comparison.
    if (unavoidable.length > 0) {
      for (const unit of [10000, 30000]) {
        const priced = buildCase({
          ...drawn,
          groups: drawn.groups.map((entry) => (unavoidable.includes(entry.key) ? { ...entry, offers: entry.offers.map((offer) => ({ ...offer, kind: offer.kind === "kept" ? "kept" : "variant", unit })) } : entry)),
        });
        const known = allocate({ groups: priced.groups, manual: [] }, priced.fees);
        assert.deepEqual(
          [placed(actual.primary), placed(actual.alternative), actual.comparison],
          [placed(known.primary), placed(known.alternative), known.comparison],
          context
        );
      }
      for (const plan of [actual.primary, actual.alternative].filter(Boolean)) {
        assert.deepEqual([plan.totals.costKop, plan.totals.marginKop, plan.totals.afterPackingKop], [null, null, null], context);
        assert.deepEqual(unavoidable.filter((key) => !unpricedKeys(plan).includes(key)), [], context);
      }
    }
    if (actual.comparison?.savingsKop > 0) assert.notEqual(actual.alternative, null, context);
    assert.deepEqual(unitsOf(actual.primary), groups.map((entry) => `${entry.lines[0].position}x${entry.quantity}`).sort(), context);

    const shuffled = buildCase(drawn);
    assert.deepEqual(allocate({ groups: shuffle(next, shuffled.groups), manual: [] }, shuffled.fees), actual, context);

    seen.cases += 1;
    seen.sizes.add(groups.length);
    if (actual.alternative) seen.alternatives += 1;
    if (actual.comparison) seen.bases.add(actual.comparison.basis);
    if (actual.comparison?.savingsKop < 0) seen.losses += 1;
    if (!pricedThroughout(actual.primary)) seen.incomplete += 1;
    if (unavoidable.length > 0) {
      seen.unavoidable += 1;
      if (actual.comparison?.savingsKop > 0) seen.savedBeside += 1;
      if (actual.comparison?.savingsKop < 0) seen.lostBeside += 1;
      if (actual.comparison && actual.comparison.savingsKop === null) seen.movedBeside += 1;
    }
  }

  assert.deepEqual([...seen.sizes].sort(), [1, 2, 3, 4, 5]);
  assert.deepEqual([...seen.bases].sort(), ["goodsAndPacking", "goodsOnly", "partial", "unavailable"]);
  const summary = JSON.stringify({ ...seen, bases: [...seen.bases], sizes: [...seen.sizes] });
  assert.ok(seen.alternatives > 100 && seen.losses > 10 && seen.incomplete > 100, summary);
  assert.ok(seen.unavoidable > 100 && seen.savedBeside > 10 && seen.lostBeside > 5 && seen.movedBeside > 10, summary);
});
