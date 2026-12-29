import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, beforeEach, test } from "node:test";
import {
  CANCELLED,
  CONFIRMED,
  DONE,
  ORDER_UID,
  PROCESSING,
  SHIPPED,
  createOrderFixtures,
} from "./order-fixtures.mjs";
import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { Client } = require("pg");
const {
  changeOrderItems,
  loadOrderView,
  orderAmounts,
} = require("../src/api/order/utils/order-item-changes.js");
const { lineAmountsKop, packingKopOf } = require("../src/api/order/utils/order-amounts.js");
const { TRACKING, SHIPMENTS } = require("../src/order-tracking/store.js");
const { REASON: REMOVAL } = require("../src/order-telegram/texts.js");
const {
  DISPOSITION,
  ORDER_REASON,
  PAGE_SIZE,
  SelectionError,
  loadOrders,
} = require("../src/supplier-procurement/orders.js");
const {
  changedOrders,
  markChanged,
  readSnapshot,
} = require("../src/supplier-procurement/snapshot.js");

const NOW = new Date("2026-12-28T10:00:00.000Z");
const MAX_PRODUCT_ID = 2147483647;
const ORDER_KEYS = [
  "buyerPackingKop",
  "disposition",
  "lines",
  "orderId",
  "reason",
  "reserved",
  "revision",
  "status",
  "statusChangedAt",
];
const LINE_KEYS = ["compositeId", "name", "odId", "position", "quantity", "revenueKop"];
const PRIVATE = {
  name: "PRIVATE-FIRST-NAME",
  last_name: "PRIVATE-LAST-NAME",
  phone_number: "PRIVATE-PHONE",
  address: "PRIVATE-ADDRESS",
  department: "PRIVATE-DEPARTMENT",
  street: "PRIVATE-STREET",
  promocode: "PRIVATE-PROMOCODE",
};
const PRIVATE_COLUMNS = new RegExp(
  [
    "phone_number|last_name|address|department|street|house|apartment",
    "ttn|carrier|confirmed_for|collected_for",
    "paid|refund_amount|promocode|idempotency|request_hash",
    '"name"|select\\s+\\*|\\.\\*',
  ].join("|"),
  "i"
);

let app;
let strapi;
let f;
let outside;
let ordersTable;
let sequence = 0;

before(async () => {
  if (SKIP_REASON) return;
  app = await startStrapi({ name: "supplier_procurement_orders" });
  strapi = app.strapi;
  f = createOrderFixtures(strapi);
  ordersTable = strapi.db.metadata.get(ORDER_UID).tableName;
  outside = new Client({ connectionString: process.env.DATABASE_URL });
  await outside.connect();
});
after(async () => {
  await outside?.end();
  await app?.stop();
});
beforeEach(async () => {
  if (SKIP_REASON) return;
  await f.orders().delete();
});

const item = (quantity = 1, extra = {}) => {
  sequence += 1;
  return {
    compositeId: `fixture-${sequence}`,
    odId: 5000 + sequence,
    name: `Вугілля ${sequence}`,
    price: 100,
    discount: 0,
    quantity,
    ...extra,
  };
};

const insert = (row = {}) =>
  f.insertOrder({ status: CONFIRMED, status_changed_at: NOW, order: [item()], ...PRIVATE, ...row });

const confirmedAt = (iso, row = {}) => insert({ status_changed_at: new Date(iso), ...row });

const addMicroseconds = (order, microseconds) =>
  outside.query(
    `update "${ordersTable}" set status_changed_at = status_changed_at + $2 * interval '1 microsecond' where id = $1`,
    [order.id, microseconds]
  );

let shipmentSequence = 0;
const addShipment = (order) => {
  shipmentSequence += 1;
  return outside.query(`insert into ${SHIPMENTS} (order_id, slot, ttn) values ($1, 1, $2)`, [
    order.id,
    `PRIVATE-TTN-${String(shipmentSequence).padStart(2, "0")}`,
  ]);
};

const registerShipment = async (order) => {
  await outside.query(
    `insert into ${TRACKING} (order_id, total, version) values ($1, 1, 1)
     on conflict (order_id) do update set version = ${TRACKING}.version + 1`,
    [order.id]
  );
  await addShipment(order);
};

const trackingVersion = async (order) => {
  const { rows } = await outside.query(`select version from ${TRACKING} where order_id = $1`, [order.id]);
  return rows[0].version;
};

const load = (selection, now = NOW) =>
  readSnapshot(strapi, (trx) => loadOrders(strapi, trx, selection, now));

const byId = async (order, now = NOW) => {
  const page = await load({ orderId: order.id }, now);
  assert.equal(page.orders.length, 1);
  return page.orders[0];
};

const captureQueries = async (work) => {
  const queries = [];
  const listen = ({ sql }) => queries.push(sql);
  strapi.db.connection.client.on("query", listen);
  try {
    return { result: await work(), queries };
  } finally {
    strapi.db.connection.client.removeListener("query", listen);
  }
};

const idsOf = (orders) => orders.map((order) => order.orderId);

const rejectsSelection = async (selection, code, now = NOW) => {
  await assert.rejects(load(selection, now), (error) => {
    assert.ok(error instanceof SelectionError, error.stack);
    assert.equal(error.code, code);
    return true;
  });
};

test("order snapshot keeps current positions", { skip: SKIP_REASON }, async () => {
  const products = [];
  for (const [index, price] of [100, 110, 120, 130].entries()) {
    products.push(await f.createProduct({ name: `Position ${index + 1}`, price, stock: 9 }));
  }
  const created = await f.createOrder(
    [1, 2, 1].map((quantity, index) => ({ compositeId: products[index].compositeId, quantity })),
    { name: PRIVATE.name, phoneNumber: PRIVATE.phone_number }
  );
  const change = (kind, lines, reason = null) =>
    changeOrderItems(strapi, created.id, { kind, reason, lines }, { at: NOW });
  const outcomes = [
    await change("remove", [{ position: 1, quantity: null }], REMOVAL.clientRefused),
    await change("remove", [{ position: 2, quantity: null }], REMOVAL.clientRefused),
    await change("restore", [{ position: 2, quantity: 1 }]),
    await change("remove", [{ position: 3, quantity: null }], REMOVAL.clientRefused),
    await change("add", [{ compositeId: products[3].compositeId, odId: products[3].odId, quantity: 2 }]),
  ];
  assert.deepEqual(outcomes.map(({ outcome }) => outcome), Array(5).fill("changed"));
  await f.orders().where("id", created.id).update({ status: CONFIRMED, status_changed_at: NOW });

  const { page, view } = await readSnapshot(strapi, async (trx) => ({
    page: await loadOrders(strapi, trx, { orderId: created.id }, NOW),
    view: await loadOrderView(strapi, created.id, trx),
  }));
  const [order] = page.orders;
  assert.deepEqual([page.undatedCount, page.undated, page.nextCursor], [null, [], null]);
  assert.deepEqual(Object.keys(order).sort(), ORDER_KEYS);
  assert.deepEqual(order.lines.map((l) => [l.position, l.quantity]), [[2, 1], [4, 2]]);
  assert.deepEqual(
    order.lines.map((l) => [l.position, l.quantity]),
    view.positions.filter((p) => p.quantity > 0).map((p) => [p.position, p.quantity])
  );
  const stored = await f.storedItems(created);
  assert.deepEqual(order.lines, [
    {
      position: 2,
      odId: products[1].odId,
      compositeId: products[1].compositeId,
      name: stored[0].name,
      quantity: 1,
      revenueKop: 11000,
    },
    {
      position: 4,
      odId: products[3].odId,
      compositeId: products[3].compositeId,
      name: stored[1].name,
      quantity: 2,
      revenueKop: 26000,
    },
  ]);
  assert.deepEqual(Object.keys(order.lines[0]).sort(), LINE_KEYS);
  assert.equal(
    order.lines.reduce((sum, l) => sum + l.revenueKop, 0),
    orderAmounts(stored).amountWithDiscount * 100
  );
  assert.deepEqual(
    [order.orderId, order.status, order.statusChangedAt, order.disposition, order.reason, order.reserved],
    [created.id, CONFIRMED, NOW.toISOString(), DISPOSITION.draft, null, true]
  );
  assert.match(order.revision, /^[0-9a-f]{64}$/);

  const bamboo = await f.catalog.bamboo();
  const { tobacco } = await f.sharedRecords();
  const promocode = await f.createPromocode({ categories: [tobacco.documentId] });
  const discounted = await f.createOrder([{ compositeId: bamboo.compositeId, quantity: 2 }], {
    promocode: promocode.name,
  });
  const promoOrder = await byId(discounted);
  assert.deepEqual(promoOrder.lines.map((l) => [l.position, l.quantity, l.revenueKop]), [[1, 2, 48000]]);
  assert.deepEqual([promoOrder.disposition, promoOrder.reason], [DISPOSITION.draft, ORDER_REASON.processing]);

  const untouched = [item(0), item(2, { price: 300, discount: 10 }), item(1, { odId: "77", compositeId: "" })];
  const plain = await byId(await insert({ order: untouched }));
  assert.deepEqual(plain.lines, [
    {
      position: 2,
      odId: untouched[1].odId,
      compositeId: untouched[1].compositeId,
      name: untouched[1].name,
      quantity: 2,
      revenueKop: 54000,
    },
    { position: 3, odId: 77, compositeId: null, name: untouched[2].name, quantity: 1, revenueKop: 10000 },
  ]);

  const textual = [item("0"), item("2", { price: 300 }), item(1, { odId: " " })];
  const fromText = await byId(await insert({ order: textual, original_items: "null" }));
  assert.deepEqual(
    [fromText.disposition, fromText.lines.map((l) => [l.position, l.quantity, l.revenueKop, l.odId])],
    [DISPOSITION.draft, [[2, 2, 60000, textual[1].odId], [3, 1, 10000, null]]]
  );

  const [other, owner] = products;
  assert.notEqual(other.odId, 77);
  assert.notEqual(other.odId, owner.odId);
  const keyed = [
    item(1, { odId: " 77 ", compositeId: other.compositeId }),
    item(1, { odId: `\t${owner.odId}\n`, compositeId: other.compositeId }),
    item(1, { odId: "" }),
    item(1, { odId: null }),
    item(1, { odId: undefined }),
    item(1, { compositeId: null }),
    item(1, { odId: "0077", compositeId: other.compositeId }),
    item(1, { odId: 1 }),
    item(1, { odId: "1" }),
    item(1, { odId: MAX_PRODUCT_ID }),
    item(1, { odId: ` ${MAX_PRODUCT_ID} ` }),
  ];
  const fromKeys = await byId(await insert({ order: keyed }));
  assert.deepEqual(
    [fromKeys.disposition, fromKeys.reason, fromKeys.lines.map((l) => [l.position, l.odId, l.compositeId])],
    [
      DISPOSITION.draft,
      null,
      [
        [1, 77, other.compositeId],
        [2, owner.odId, other.compositeId],
        [3, null, keyed[2].compositeId],
        [4, null, keyed[3].compositeId],
        [5, null, keyed[4].compositeId],
        [6, keyed[5].odId, null],
        [7, 77, other.compositeId],
        [8, 1, keyed[7].compositeId],
        [9, 1, keyed[8].compositeId],
        [10, MAX_PRODUCT_ID, keyed[9].compositeId],
        [11, MAX_PRODUCT_ID, keyed[10].compositeId],
      ],
    ]
  );

  const unreadableKeys = {
    "text odId": { odId: "seventy" },
    "fractional odId": { odId: 7.5 },
    "fractional odId text": { odId: " 7.5 " },
    "unsafe odId text": { odId: "9007199254740993" },
    "unsafe odId number": { odId: 2 ** 53 },
    "odId text that rounds to an integer": { odId: "77.000000000000001" },
    "odId text that rounds to an integer without compositeId": { odId: "77.000000000000001", compositeId: null },
    "padded odId text that rounds to an integer": { odId: " 77.000000000000001 ", compositeId: other.compositeId },
    "odId text with a zero fraction": { odId: "77.0" },
    "exponent odId text": { odId: "1e2" },
    "odId text that underflows to zero": { odId: "1e-9999" },
    "hexadecimal odId text": { odId: "0x4D" },
    "signed odId text": { odId: "+77" },
    "odId text with a gap": { odId: "7 7" },
    "zero odId": { odId: 0 },
    "zero odId text": { odId: "000" },
    "negative odId": { odId: -77 },
    "negative odId text": { odId: "-77" },
    "odId above the product id range": { odId: MAX_PRODUCT_ID + 1 },
    "odId text above the product id range": { odId: String(MAX_PRODUCT_ID + 1) },
    "odId that is a flag": { odId: true },
    "odId that is an object": { odId: { value: 77 } },
    "compositeId that is a number": { compositeId: 77 },
    "compositeId that is a flag": { compositeId: true },
    "compositeId that is a list": { compositeId: [other.compositeId] },
  };
  const doubtful = Object.values(unreadableKeys).map((keys) => item(2, { ...keys, price: 50 }));
  const trusted = item(1);
  const mixed = await byId(await insert({ order: [...doubtful, trusted] }));
  assert.deepEqual([mixed.disposition, mixed.reason], [DISPOSITION.draft, null]);
  assert.deepEqual(
    Object.fromEntries(Object.keys(unreadableKeys).map((label, index) => [label, mixed.lines[index]])),
    Object.fromEntries(
      Object.keys(unreadableKeys).map((label, index) => [
        label,
        { position: index + 1, odId: null, compositeId: null, name: doubtful[index].name, quantity: 2, revenueKop: 10000 },
      ])
    )
  );
  assert.deepEqual(mixed.lines.at(-1), {
    position: doubtful.length + 1,
    odId: trusted.odId,
    compositeId: trusted.compositeId,
    name: trusted.name,
    quantity: 1,
    revenueKop: 10000,
  });

  const original = [item(1), item(1), item(1)];
  const edited = (lines) => insert({ original_items: JSON.stringify(original), order: lines });
  const numberedBy = (damaged, lines = [{ ...original[0], position: 1 }]) =>
    insert({ original_items: JSON.stringify(damaged), order: lines });
  const kept = await byId(await edited([{ ...original[2], position: 3 }, { ...original[0], position: 1, quantity: 0 }]));
  assert.deepEqual([kept.disposition, kept.lines.map((l) => [l.position, l.quantity])], [DISPOSITION.draft, [[3, 1]]]);

  const invalid = {
    "duplicate position": await edited([{ ...original[0], position: 1 }, { ...original[1], position: 1 }]),
    "position outside the original list": await edited([{ ...original[0], position: 4 }]),
    "missing position after an edit": await edited([original[0]]),
    "negative quantity": await insert({ order: [item(-1)] }),
    "fractional quantity": await insert({ order: [item(1.5)] }),
    "text quantity": await insert({ order: [item("many")] }),
    "missing quantity": await insert({ order: [item(null)] }),
    "blank quantity beside a valid line": await insert({ order: [item(" "), item(1)] }),
    "empty quantity beside a valid line": await insert({ order: [item(""), item(1)] }),
    "padded quantity": await insert({ order: [item(" 2 ")] }),
    "quantity in another notation": await insert({ order: [item("0x2")] }),
    "unsafe quantity text": await insert({ order: [item("9007199254740993", { price: 0 }), item(1)] }),
    "unsafe quantity number": await insert({ order: [item(2 ** 53, { price: 0 }), item(1)] }),
    "original items that are an object": await numberedBy({}, [{ ...original[0], position: 4 }]),
    "original items that are text": await numberedBy("broken"),
    "original items that are empty text": await numberedBy(""),
    "original items that are a number": await numberedBy(0),
    "original items that are a flag": await numberedBy(false),
    "original line that is not an object": await numberedBy([7]),
    "line that is not an object": await insert({ order: [null] }),
    "items that are not a list": await insert({ order: { quantity: 1 } }),
    "missing items": await insert({ order: undefined }),
  };
  const refused = {};
  for (const [label, row] of Object.entries(invalid)) {
    const order = await byId(row);
    refused[label] = [order.disposition, order.reason, order.lines];
  }
  assert.deepEqual(
    refused,
    Object.fromEntries(
      Object.keys(invalid).map((label) => [label, [DISPOSITION.review, ORDER_REASON.linesInvalid, []]])
    )
  );
  for (const lines of [[], [item(0), item(0)]]) {
    const order = await byId(await insert({ order: lines }));
    assert.deepEqual([order.disposition, order.reason, order.lines], [DISPOSITION.review, ORDER_REASON.noLines, []]);
  }

  const released = await byId(await insert({ stock_reserved: false }));
  const legacy = await byId(await insert({ stock_reserved: null }));
  const held = await byId(await insert({ stock_reserved: true }));
  assert.deepEqual([released.reserved, legacy.reserved, held.reserved], [false, true, true]);
});

test("order snapshot reads goods revenue apart from the packing the buyer paid", { skip: SKIP_REASON }, async () => {
  const sold = (price, quantity = 1, packingKop = 2000, extra = {}) =>
    item(quantity, { price, promoPricing: { status: "cost", packingKop }, ...extra });
  const other = (status, quantity = 1, extra = {}) => item(quantity, { promoPricing: { status, packingKop: 0 }, ...extra });
  const facts = (order) => [order.disposition, order.reason, order.buyerPackingKop, order.lines.map((l) => [l.position, l.quantity, l.revenueKop])];
  const read = async (items, row = {}) => facts(await byId(await insert({ order: items, ...row })));
  const draft = (buyerPackingKop, lines) => [DISPOSITION.draft, null, buyerPackingKop, lines];

  assert.deepEqual(await read([sold(120), sold(180)]), draft(2000, [[1, 1, 12000], [2, 1, 18000]]));
  assert.deepEqual(await read([sold(50.1), sold(120.11)]), draft(2000, [[1, 1, 5010], [2, 1, 12011]]));
  assert.deepEqual(await read([sold(50.1, 3), sold(0.07, 2), sold(1.15, 1, 0)]), draft(2000, [[1, 3, 15030], [2, 2, 14], [3, 1, 115]]));
  assert.deepEqual(await read([sold(120, 1, 0), sold(180, "2")]), draft(2000, [[1, 1, 12000], [2, 2, 36000]]));
  assert.deepEqual(await read([sold(120, 1, 0), sold(180, 1, 0)]), draft(0, [[1, 1, 12000], [2, 1, 18000]]));
  assert.deepEqual(await read([sold(120, 1, 2000), sold(180, 1, 1500)]), draft(2000, [[1, 1, 12000], [2, 1, 18000]]));

  // Orders without a line sold at cost read as before and carry no payment.
  const legacy = [item(2, { price: 300, discount: 10 }), item(3, { price: 99.5 }), item(1, { price: 100, discount: 33 })];
  assert.deepEqual(await read(legacy), draft(0, [[1, 2, 54000], [2, 3, 29800], [3, 1, 6700]]));
  const mixed = [sold(123.45, 2), other("fallback", 1, { price: 100, discount: 10 }), other("regular", 1, { price: 50 })];
  assert.deepEqual(await read(mixed), draft(2000, [[1, 2, 24690], [2, 1, 9000], [3, 1, 5000]]));
  assert.deepEqual(await read([other("fallback", 1, { promoPricing: { status: "fallback", packingKop: 2000 } })]), draft(0, [[1, 1, 10000]]));

  // A removed line pays nothing: the payment follows the lines that are left.
  const pair = [sold(120), sold(180)];
  const kept = (quantities) => pair.map((line, index) => ({ ...line, position: index + 1, quantity: quantities[index] }));
  const edited = (items) => read(items, { original_items: JSON.stringify(pair) });
  assert.deepEqual(await edited(kept([0, 1])), draft(2000, [[2, 1, 18000]]));
  assert.deepEqual(await edited(kept([1, 0])), draft(2000, [[1, 1, 12000]]));
  assert.deepEqual(await edited(kept([0, 0])), [DISPOSITION.review, ORDER_REASON.noLines, null, []]);
  const withPlain = [sold(120), other("regular", 1, { price: 50 })];
  const lastSold = withPlain.map((line, index) => ({ ...line, position: index + 1, quantity: index }));
  assert.deepEqual(await read(lastSold, { original_items: JSON.stringify(withPlain) }), draft(0, [[2, 1, 5000]]));

  // A payment or a price that is no whole, safe amount leaves nothing to count.
  const unreadable = [DISPOSITION.review, ORDER_REASON.linesInvalid, null, []];
  for (const packingKop of ["2000", 2000.5, Number.MAX_SAFE_INTEGER + 1, 1e300]) {
    assert.deepEqual(await read([sold(120, 1, packingKop), sold(180)]), unreadable, String(packingKop));
  }
  for (const price of [1e15, -1, 1e300]) {
    assert.deepEqual(await read([sold(120), sold(price)]), unreadable, String(price));
  }
  assert.deepEqual(await read([sold(120, 1, -5), sold(180, 1, 0)]), draft(0, [[1, 1, 12000], [2, 1, 18000]]));
  const skipped = await byId(await insert({ order: pair, status: CANCELLED }));
  assert.deepEqual([skipped.disposition, skipped.buyerPackingKop, skipped.lines], [DISPOSITION.skip, null, []]);
  const partlyRefunded = await byId(await insert({ order: pair, refund: "partial" }));
  assert.deepEqual([partlyRefunded.disposition, partlyRefunded.buyerPackingKop], [DISPOSITION.review, 2000]);

  // The order the shop itself stores for a purchase-price promo code: the same amounts as the buyer was charged.
  const { order: created, cost, fallback, regular, positionOf } = await f.createCostOrder();
  const stored = await f.storedItems(created);
  const charged = await byId(created);
  // The checkout stores lines by product code, so their places differ from run to run.
  const charges = [
    [cost, { status: "cost", packingKop: 2000 }, 2, 24690],
    [fallback, { status: "fallback", packingKop: 0 }, 1, 9000],
    [regular, { status: "regular", packingKop: 0 }, 1, 5000],
  ].sort((a, b) => positionOf(a[0]) - positionOf(b[0]));
  const placed = (rows) => rows.map(([product, , quantity, kop]) => [positionOf(product), quantity, kop]);
  assert.deepEqual(stored.map((line) => line.promoPricing), charges.map(([, pricing]) => pricing));
  assert.deepEqual(facts(charged), [DISPOSITION.draft, ORDER_REASON.processing, 2000, placed(charges)]);
  assert.deepEqual(charged.lines.map((l) => l.revenueKop), stored.map((line) => lineAmountsKop(line).totalKop));
  assert.equal(
    charged.lines.reduce((sum, l) => sum + l.revenueKop, charged.buyerPackingKop),
    Math.round(orderAmounts(stored).amountWithDiscount * 100)
  );
  assert.deepEqual(Object.keys(charged).sort(), ORDER_KEYS);
  assert.deepEqual(Object.keys(charged.lines[0]).sort(), LINE_KEYS);

  const removal = await changeOrderItems(
    strapi,
    created.id,
    { kind: "remove", reason: REMOVAL.clientRefused, lines: [{ position: positionOf(cost), quantity: null }] },
    { at: NOW }
  );
  assert.equal(removal.outcome, "changed");
  const left = await f.storedItems(created);
  const afterRemoval = await byId(created);
  assert.equal(packingKopOf(left), 0);
  assert.deepEqual(facts(afterRemoval), [DISPOSITION.draft, ORDER_REASON.processing, 0, placed(charges.filter(([product]) => product !== cost))]);
});

const packingCases = () => {
  const priced = (price, promoPricing, quantity = 1) => item(quantity, { price, promoPricing });
  const sold = (price, packingKop, quantity = 1) => priced(price, { status: "cost", packingKop }, quantity);
  const facts = (order) => [order.disposition, order.reason, order.buyerPackingKop, order.lines.map((l) => [l.position, l.revenueKop])];
  const read = async (items, row = {}) => facts(await byId(await insert({ order: items, ...row })));
  const afterRemoval = (pair, quantities) => ({
    order: pair.map((line, index) => ({ ...line, position: index + 1, quantity: quantities[index] })),
    original_items: JSON.stringify(pair),
  });
  const edited = (pair, quantities) => {
    const { order, ...row } = afterRemoval(pair, quantities);
    return read(order, row);
  };
  const draft = (buyerPackingKop, lines = [[1, 12000], [2, 18000]]) => [DISPOSITION.draft, null, buyerPackingKop, lines];
  const unreadable = [DISPOSITION.review, ORDER_REASON.linesInvalid, null, []];
  const shapes = [{ toString: "20" }, { valueOf: "20", toString: "20" }, [{ toString: "20" }], {}, { amount: 2000 }, [], [2000]];
  return { priced, sold, facts, read, afterRemoval, edited, draft, unreadable, shapes, bad: [20.5, "2000", Number.MAX_SAFE_INTEGER + 1, 1e300] };
};

test("order snapshot rejects an unreadable packing payment on any line still sold at cost", { skip: SKIP_REASON }, async () => {
  const { sold, read, edited, bad } = packingCases();
  const seen = {};
  for (const value of bad) {
    seen[`after a whole payment: ${value}`] = await read([sold(120, 2000), sold(180, value)]);
    seen[`before a whole payment: ${value}`] = await read([sold(120, value), sold(180, 2000)]);
    seen[`after a line with none and a whole payment: ${value}`] = await read([sold(120, 0), sold(180, 2000), sold(90, value)]);
    seen[`between two whole payments: ${value}`] = await read([sold(120, 2000), sold(180, value), sold(90, 2000)]);
    seen[`with a quantity stored as text: ${value}`] = await read([sold(120, 2000), sold(180, value, "2")]);
    seen[`left alone by a removal: ${value}`] = await edited([sold(120, 2000), sold(180, value)], [0, 1]);
  }
  const unreadable = [DISPOSITION.review, ORDER_REASON.linesInvalid, null, []];
  assert.deepEqual(seen, Object.fromEntries(Object.keys(seen).map((name) => [name, unreadable])));
});

test("order snapshot keeps the packing payment where an unreadable one is on no line still sold at cost", { skip: SKIP_REASON }, async () => {
  const { priced, sold, read, edited, draft, bad } = packingCases();
  for (const value of bad) {
    assert.deepEqual(await edited([sold(120, 2000), sold(180, value)], [1, 0]), draft(2000, [[1, 12000]]), `removed: ${value}`);
    assert.deepEqual(await edited([sold(120, value), sold(180, 2000)], [0, 1]), draft(2000, [[2, 18000]]), `removed first: ${value}`);
    for (const promoPricing of [{ status: "regular", packingKop: value }, { status: "fallback", packingKop: value }, { packingKop: value }]) {
      assert.deepEqual(await read([sold(120, 2000), priced(180, promoPricing)]), draft(2000), `${promoPricing.status}: ${value}`);
      assert.deepEqual(await read([priced(120, promoPricing), sold(180, 2000)]), draft(2000), `${promoPricing.status} first: ${value}`);
    }
  }

  // A payment that is not above zero is no payment in either place, and whole payments that differ keep the first.
  for (const none of [0, -5, -20.5, null]) {
    assert.deepEqual(await read([sold(120, 2000), sold(180, none)]), draft(2000), `after: ${none}`);
    assert.deepEqual(await read([sold(120, none), sold(180, 2000)]), draft(2000), `before: ${none}`);
  }
  assert.deepEqual(await read([sold(120, 2000), sold(180, 1500)]), draft(2000));
  assert.deepEqual(await read([sold(120, 1500), sold(180, 2000)]), draft(1500));
  assert.deepEqual(await read([sold(120, 2000), sold(180, 2000)]), draft(2000));
  assert.deepEqual(await read([sold(120, 2000), item(1, { price: 300, discount: 10 })]), draft(2000, [[1, 12000], [2, 27000]]));
  assert.deepEqual(await read([item(1, { price: 300, discount: 10 }), sold(180, 2000)]), draft(2000, [[1, 27000], [2, 18000]]));
});

test("order snapshot rejects a packing payment stored as an object or a list on any line still sold at cost", { skip: SKIP_REASON }, async () => {
  const { sold, read, edited, unreadable, shapes } = packingCases();
  const seen = {};
  const outcome = (reading) => reading.catch((error) => `threw ${error.name}`);
  for (const value of shapes) {
    const label = JSON.stringify(value);
    seen[`alone: ${label}`] = await outcome(read([sold(120, value)]));
    seen[`after a whole payment: ${label}`] = await outcome(read([sold(120, 2000), sold(180, value)]));
    seen[`before a whole payment: ${label}`] = await outcome(read([sold(120, value), sold(180, 2000)]));
    seen[`after a line with none and a whole payment: ${label}`] = await outcome(read([sold(120, 0), sold(180, 2000), sold(90, value)]));
    seen[`between two whole payments: ${label}`] = await outcome(read([sold(120, 2000), sold(180, value), sold(90, 2000)]));
    seen[`with a quantity stored as text: ${label}`] = await outcome(read([sold(120, 2000), sold(180, value, "2")]));
    seen[`left alone by a removal: ${label}`] = await outcome(edited([sold(120, 2000), sold(180, value)], [0, 1]));
  }
  assert.deepEqual(seen, Object.fromEntries(Object.keys(seen).map((name) => [name, unreadable])));
});

test("order snapshot reads a whole page beside an order whose packing payment is an object or a list", { skip: SKIP_REASON }, async () => {
  const { priced, sold, facts, read, afterRemoval, edited, draft, unreadable, shapes } = packingCases();
  for (const value of shapes) {
    const label = JSON.stringify(value);
    await f.orders().delete();
    const rows = [
      { order: [sold(120, 2000), sold(180, 2000)] },
      { order: [sold(120, 2000), sold(180, value)] },
      { order: [sold(120, value), sold(180, 2000)] },
      afterRemoval([sold(120, 2000), sold(180, value)], [1, 0]),
      { order: [sold(120, 2000), priced(180, { status: "regular", packingKop: value })] },
    ];
    const placed = [];
    for (const row of rows) placed.push(await insert(row));
    const expected = [draft(2000), unreadable, unreadable, draft(2000, [[1, 12000]]), draft(2000)];

    const page = await load({ confirmedToday: true });
    assert.deepEqual(idsOf(page.orders), placed.map((order) => order.id), label);
    assert.deepEqual(page.orders.map(facts), expected, label);
    assert.equal(page.nextCursor, null, label);
    for (const [index, order] of placed.entries()) assert.deepEqual(facts(await byId(order)), expected[index], `${label} alone, order ${index + 1}`);

    assert.deepEqual(await edited([sold(120, value), sold(180, 2000)], [0, 1]), draft(2000, [[2, 18000]]), `removed first: ${label}`);
    for (const promoPricing of [{ status: "regular", packingKop: value }, { status: "fallback", packingKop: value }, { packingKop: value }]) {
      assert.deepEqual(await read([sold(120, 2000), priced(180, promoPricing)]), draft(2000), `${promoPricing.status}: ${label}`);
      assert.deepEqual(await read([priced(120, promoPricing), sold(180, 2000)]), draft(2000), `${promoPricing.status} first: ${label}`);
    }
  }

  // A line sold at cost with no payment written at all still leaves the payment of its neighbour.
  assert.deepEqual(await read([sold(120, 2000), priced(180, { status: "cost" })]), draft(2000));
  assert.deepEqual(await read([priced(120, { status: "cost" }), sold(180, 2000)]), draft(2000));
});

test("order snapshot rejects a price or an applied discount stored as an object or a list and reads the rest of the page", { skip: SKIP_REASON }, async () => {
  const { sold, facts, afterRemoval, draft, unreadable, shapes } = packingCases();
  const plain = (extra, quantity = 1) => item(quantity, { price: 120, discount: 0, ...extra });
  const outcome = (reading) => reading.catch((error) => `threw ${error.name}`);
  const read = (items, row = {}) => outcome(insert({ order: items, ...row }).then(byId).then(facts));
  const seen = {};
  for (const value of shapes) {
    const label = JSON.stringify(value);
    seen[`a price alone: ${label}`] = await read([plain({ price: value })]);
    seen[`a price after a whole line: ${label}`] = await read([plain(), plain({ price: value })]);
    seen[`a price before a whole line: ${label}`] = await read([plain({ price: value }), plain()]);
    seen[`a price with a quantity stored as text: ${label}`] = await read([plain(), plain({ price: value }, "2")]);
    seen[`a price of a line sold at cost: ${label}`] = await read([sold(120, 2000), { ...sold(180, 2000), price: value }]);
    seen[`a discount alone: ${label}`] = await read([plain({ discount: value })]);
    seen[`a discount after a whole line: ${label}`] = await read([plain(), plain({ discount: value })]);
    seen[`a discount before a line sold at cost: ${label}`] = await read([plain({ discount: value }), sold(180, 2000)]);
    seen[`a discount of a line the promo code did not price: ${label}`] = await read([plain({ discount: value, promoPricing: { status: "fallback", packingKop: 0 } })]);
  }
  assert.deepEqual(seen, Object.fromEntries(Object.keys(seen).map((name) => [name, unreadable])));

  for (const value of shapes) {
    const label = JSON.stringify(value);
    await f.orders().delete();
    const pair = [plain(), plain({ price: 180 })];
    const rows = [
      { order: pair },
      { order: [plain(), plain({ price: value })] },
      { order: [plain({ discount: value }), plain({ price: 180 })] },
      afterRemoval([plain(), plain({ price: value, discount: value })], [1, 0]),
      { order: [sold(120, 2000), { ...sold(180, 2000), discount: value }] },
    ];
    const placed = [];
    for (const row of rows) placed.push(await insert(row));
    const expected = [draft(0), unreadable, unreadable, draft(0, [[1, 12000]]), draft(2000)];

    const page = await outcome(load({ confirmedToday: true }));
    assert.deepEqual(idsOf(page.orders ?? []), placed.map((order) => order.id), `${label}: ${page}`);
    assert.deepEqual(page.orders.map(facts), expected, label);
    assert.equal(page.nextCursor, null, label);
    for (const [index, order] of placed.entries()) assert.deepEqual(facts(await byId(order)), expected[index], `${label} alone, order ${index + 1}`);
  }

  // What is stored as a number, a text or nothing is read as before, and so is a working discount.
  assert.deepEqual(await read([plain({ price: "120" }), plain({ price: 180, discount: "10" })]), draft(0, [[1, 12000], [2, 16200]]));
  assert.deepEqual(await read([plain({ price: null }), plain({ price: "abc", discount: null }), plain({ price: 180, discount: "abc" })]), draft(0, [[1, 0], [2, 0], [3, 18000]]));
  assert.deepEqual(await read([plain({ price: true }), plain({ price: 300, discount: 10 }), sold(180, 2000)]), draft(2000, [[1, 100], [2, 27000], [3, 18000]]));
  assert.deepEqual(
    await read([{ ...sold(120, 2000), discount: 50 }, { ...sold(180.5, 2000), discount: "abc" }]),
    draft(2000, [[1, 12000], [2, 18050]]),
    "a line sold at cost takes no discount, whatever is stored for it"
  );
});

test("order snapshot classifies every status", { skip: SKIP_REASON }, async () => {
  const shipped = await insert();
  await registerShipment(shipped);
  const cases = [
    ["confirmed", await insert(), DISPOSITION.draft, null, 1],
    ["processing", await insert({ status: PROCESSING }), DISPOSITION.draft, ORDER_REASON.processing, 1],
    ["cancelled", await insert({ status: CANCELLED }), DISPOSITION.skip, ORDER_REASON.cancelled, 0],
    ["shipped", await insert({ status: SHIPPED }), DISPOSITION.skip, ORDER_REASON.shipped, 0],
    ["done", await insert({ status: DONE }), DISPOSITION.skip, ORDER_REASON.done, 0],
    ["full refund", await insert({ refund: "full" }), DISPOSITION.skip, ORDER_REASON.refundFull, 0],
    [
      "full refund while processing",
      await insert({ status: PROCESSING, refund: "full" }),
      DISPOSITION.skip,
      ORDER_REASON.refundFull,
      0,
    ],
    [
      "cancelled with a partial refund",
      await insert({ status: CANCELLED, refund: "partial" }),
      DISPOSITION.skip,
      ORDER_REASON.cancelled,
      0,
    ],
    ["partial refund", await insert({ refund: "partial" }), DISPOSITION.review, ORDER_REASON.refundPartial, 1],
    [
      "partial refund while processing",
      await insert({ status: PROCESSING, refund: "partial" }),
      DISPOSITION.review,
      ORDER_REASON.refundPartial,
      1,
    ],
    ["registered shipment", shipped, DISPOSITION.review, ORDER_REASON.shipmentRegistered, 1],
    ["empty status", await insert({ status: null }), DISPOSITION.review, ORDER_REASON.statusUnknown, 1],
    ["blank status", await insert({ status: "" }), DISPOSITION.review, ORDER_REASON.statusUnknown, 1],
    ["unknown status", await insert({ status: "Нове" }), DISPOSITION.review, ORDER_REASON.statusUnknown, 1],
    ...(await Promise.all(
      ["constructor", "toString", "hasOwnProperty", "__proto__"].map(async (status) => [
        `status named ${status}`,
        await insert({ status }),
        DISPOSITION.review,
        ORDER_REASON.statusUnknown,
        1,
      ])
    )),
    [
      "unknown status with broken lines",
      await insert({ status: "Нове", order: [item(-1)] }),
      DISPOSITION.review,
      ORDER_REASON.statusUnknown,
      0,
    ],
  ];
  const decided = {};
  for (const [label, row] of cases) {
    const order = await byId(row);
    decided[label] = [order.orderId, order.disposition, order.reason, order.lines.length];
  }
  assert.deepEqual(
    decided,
    Object.fromEntries(
      cases.map(([label, row, disposition, reason, lines]) => [label, [row.id, disposition, reason, lines]])
    )
  );

  const missingId = cases.at(-1)[1].id + 1000;
  const missing = await load({ orderId: missingId });
  assert.deepEqual(missing, {
    orders: [
      {
        orderId: missingId,
        status: null,
        statusChangedAt: null,
        disposition: DISPOSITION.skip,
        reason: ORDER_REASON.notFound,
        reserved: null,
        lines: [],
        buyerPackingKop: null,
        revision: null,
      },
    ],
    undatedCount: null,
    undated: [],
    nextCursor: null,
  });
  assert.deepEqual(await changedOrders(strapi, missing.orders), new Set());

  const undatedConfirmed = await byId(await insert({ status_changed_at: null }));
  assert.deepEqual(
    [undatedConfirmed.disposition, undatedConfirmed.reason, undatedConfirmed.statusChangedAt],
    [DISPOSITION.draft, null, null]
  );

  for (const selection of [
    null,
    {},
    { orderId: 0 },
    { orderId: -3 },
    { orderId: 1.5 },
    { orderId: "7" },
    { orderId: 2147483648 },
    { confirmedToday: false },
    { confirmedUndated: "yes" },
    { orderId: 1, confirmedToday: true },
    { confirmedToday: true, confirmedUndated: true },
  ]) {
    await rejectsSelection(selection, "selection");
  }
  await rejectsSelection({ orderId: 1, cursor: { kind: "undated", afterId: 1 } }, "cursor");
  await assert.rejects(load({ orderId: 1 }, new Date("nope")), TypeError);
});

test("order snapshot uses Kyiv confirmation day", { skip: SKIP_REASON }, async () => {
  const longAgo = new Date("2026-12-01T09:00:00.000Z");
  const beforeStart = await confirmedAt("2026-12-27T21:59:59.999Z", { created_at: NOW });
  await addMicroseconds(beforeStart, 999);
  const atStart = await confirmedAt("2026-12-27T22:00:00.000Z");
  const beforeEnd = await confirmedAt("2026-12-28T21:59:59.999Z", { created_at: longAgo });
  await addMicroseconds(beforeEnd, 999);
  await registerShipment(beforeEnd);
  const atEnd = await confirmedAt("2026-12-28T22:00:00.000Z");
  const noStamp = await insert({ status_changed_at: null });
  await insert({ status: PROCESSING });
  await insert({ status: SHIPPED });
  await insert({ status: PROCESSING, status_changed_at: null });

  const { result: page, queries } = await captureQueries(() => load({ confirmedToday: true }));
  assert.deepEqual(page.orders.map((o) => o.orderId), [atStart.id, beforeEnd.id]);
  assert.deepEqual([page.undatedCount, page.undated], [1, []]);
  assert.equal(page.nextCursor, null);
  assert.deepEqual(
    page.orders.map((o) => [o.statusChangedAt, o.disposition, o.reason, o.lines.length]),
    [
      ["2026-12-27T22:00:00.000Z", DISPOSITION.draft, null, 1],
      ["2026-12-28T21:59:59.999Z", DISPOSITION.review, ORDER_REASON.shipmentRegistered, 1],
    ]
  );
  assert.deepEqual(Object.keys(page.orders[0]).sort(), ORDER_KEYS);
  const reads = queries.filter((sql) => /^\s*(select|with)\b/i.test(sql));
  assert.equal(reads.length, 3, reads.join("\n"));
  for (const sql of queries) assert.doesNotMatch(sql, PRIVATE_COLUMNS);
  assert.equal(/PRIVATE/.test(JSON.stringify(page)), false);

  const undatedPage = await load({ confirmedUndated: true });
  assert.deepEqual(undatedPage.undated.map((o) => o.orderId), [noStamp.id]);
  assert.deepEqual(undatedPage.orders, []);

  for (const instant of ["2026-12-27T22:00:00.000Z", "2026-12-28T21:59:59.999Z"]) {
    assert.deepEqual(idsOf((await load({ confirmedToday: true }, new Date(instant))).orders), [atStart.id, beforeEnd.id]);
  }
  assert.deepEqual(
    idsOf((await load({ confirmedToday: true }, new Date("2026-12-27T21:59:59.999Z"))).orders),
    [beforeStart.id]
  );
  assert.deepEqual(idsOf((await load({ confirmedToday: true }, new Date("2026-12-28T22:00:00.000Z"))).orders), [atEnd.id]);

  const spring = {
    before: await confirmedAt("2027-03-27T21:59:59.999Z"),
    first: await confirmedAt("2027-03-27T22:00:00.000Z"),
    last: await confirmedAt("2027-03-28T20:59:59.999Z"),
    next: await confirmedAt("2027-03-28T21:00:00.000Z"),
  };
  const autumn = {
    before: await confirmedAt("2027-10-30T20:59:59.999Z"),
    first: await confirmedAt("2027-10-30T21:00:00.000Z"),
    last: await confirmedAt("2027-10-31T21:59:59.999Z"),
    next: await confirmedAt("2027-10-31T22:00:00.000Z"),
  };
  const dayOf = async (iso) => idsOf((await load({ confirmedToday: true }, new Date(iso))).orders);
  assert.deepEqual(await dayOf("2027-03-27T12:00:00.000Z"), [spring.before.id]);
  assert.deepEqual(await dayOf("2027-03-28T02:30:00.000Z"), [spring.first.id, spring.last.id]);
  assert.deepEqual(await dayOf("2027-03-28T20:59:59.999Z"), [spring.first.id, spring.last.id]);
  assert.deepEqual(await dayOf("2027-03-28T21:00:00.000Z"), [spring.next.id]);
  assert.deepEqual(await dayOf("2027-10-30T20:59:59.999Z"), [autumn.before.id]);
  assert.deepEqual(await dayOf("2027-10-31T00:30:00.000Z"), [autumn.first.id, autumn.last.id]);
  assert.deepEqual(await dayOf("2027-10-31T21:59:59.999Z"), [autumn.first.id, autumn.last.id]);
  assert.deepEqual(await dayOf("2027-10-31T22:00:00.000Z"), [autumn.next.id]);
});

test("order snapshot separates undated confirmations", { skip: SKIP_REASON }, async () => {
  const times = [
    "2026-12-28T09:30:00.123Z",
    "2026-12-28T09:10:00.000Z",
    "2026-12-28T09:30:00.123Z",
    "2026-12-28T09:05:00.000Z",
    "2026-12-28T09:30:00.123Z",
    "2026-12-28T09:00:00.000Z",
  ];
  const dated = [];
  for (const time of times) dated.push(await confirmedAt(time));
  await addMicroseconds(dated[0], 456);
  await addMicroseconds(dated[2], 456);
  await addMicroseconds(dated[4], 400);
  const byConfirmationThenId = [5, 3, 1, 4, 0, 2].map((index) => dated[index].id);
  assert.notDeepEqual(byConfirmationThenId, dated.map(({ id }) => id));

  const old = new Date("2026-11-02T08:00:00.000Z");
  const undated = [];
  for (let index = 0; index < PAGE_SIZE + 2; index += 1) {
    undated.push(await insert({ status_changed_at: null, created_at: old, updated_at: old }));
  }
  await insert({ status: PROCESSING, status_changed_at: null });
  await insert({ status: CANCELLED, status_changed_at: null });

  const first = await load({ confirmedToday: true });
  assert.deepEqual(first.nextCursor, {
    kind: "today",
    day: "2026-12-28",
    afterConfirmedAt: first.nextCursor.afterConfirmedAt,
    afterId: dated[0].id,
  });
  assert.match(first.nextCursor.afterConfirmedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.123456$/);
  const { result: next, queries } = await captureQueries(() =>
    load({ confirmedToday: true, cursor: JSON.parse(JSON.stringify(first.nextCursor)) })
  );
  assert.deepEqual([first.orders.length, next.orders.length], [5, 1]);
  assert.deepEqual([...first.orders, ...next.orders].map((o) => o.orderId), byConfirmationThenId);
  assert.equal(next.nextCursor, null);
  assert.deepEqual([first.undatedCount, first.undated], [undated.length, []]);
  assert.deepEqual([next.undatedCount, next.undated], [undated.length, []]);
  assert.equal(queries.filter((sql) => /^\s*(select|with)\b/i.test(sql)).length, 3);
  assert.ok(first.orders.every((o) => o.disposition === DISPOSITION.draft && o.lines.length === 1));

  const emptyDay = await load({ confirmedToday: true }, new Date("2026-12-30T10:00:00.000Z"));
  assert.deepEqual([emptyDay.orders, emptyDay.undatedCount], [[], undated.length]);
  assert.deepEqual([emptyDay.undated, emptyDay.nextCursor], [[], null]);

  const { result: undatedPage, queries: undatedQueries } = await captureQueries(() => load({ confirmedUndated: true }));
  assert.deepEqual(undatedPage.orders, []);
  assert.equal(undatedPage.undatedCount, undated.length);
  assert.deepEqual(
    undatedPage.undated,
    undated.slice(0, PAGE_SIZE).map(({ id }) => ({
      orderId: id,
      status: CONFIRMED,
      reason: ORDER_REASON.confirmationUndated,
    }))
  );
  assert.deepEqual(undatedPage.nextCursor, { kind: "undated", afterId: undated[PAGE_SIZE - 1].id });
  assert.equal(undatedQueries.filter((sql) => /^\s*(select|with)\b/i.test(sql)).length, 2);
  for (const sql of undatedQueries) {
    assert.doesNotMatch(sql, PRIVATE_COLUMNS);
    assert.doesNotMatch(sql, /"order"|original_items/);
  }
  const undatedRest = await load({ confirmedUndated: true, cursor: undatedPage.nextCursor });
  assert.deepEqual(idsOf(undatedRest.undated), undated.slice(PAGE_SIZE).map(({ id }) => id));
  assert.deepEqual([undatedRest.orders, undatedRest.undatedCount, undatedRest.nextCursor], [[], undated.length, null]);

  await rejectsSelection({ confirmedToday: true, cursor: undatedPage.nextCursor }, "cursor");
  await rejectsSelection({ confirmedUndated: true, cursor: first.nextCursor }, "cursor");
  await rejectsSelection(
    { confirmedToday: true, cursor: first.nextCursor },
    "cursor-expired",
    new Date("2026-12-28T22:00:00.000Z")
  );
  const today = first.nextCursor;
  for (const cursor of [
    null,
    "today",
    {},
    { ...today, afterConfirmedAt: "2026-12-28T09:30:00.123Z" },
    { ...today, afterConfirmedAt: "2026-02-30T09:30:00.123456" },
    { ...today, afterConfirmedAt: "2026-12-28T09:30:00.123456'; select 1; --" },
    { ...today, afterId: 0 },
    { ...today, afterId: "5" },
    { ...today, afterId: 2147483648 },
    { ...today, day: 20261228 },
    { ...today, extra: true },
  ]) {
    await rejectsSelection({ confirmedToday: true, cursor }, "cursor");
  }
  for (const cursor of [{ kind: "undated" }, { kind: "undated", afterId: -1 }, { kind: "undated", afterId: 1, day: "2026-12-28" }]) {
    await rejectsSelection({ confirmedUndated: true, cursor }, "cursor");
  }
});

test("order snapshot notices a concurrent shipment", { skip: SKIP_REASON }, async () => {
  const row = await insert();
  const order = await readSnapshot(strapi, async (trx) => {
    const isolation = await trx.raw(
      "select current_setting('transaction_isolation') as level, current_setting('transaction_read_only') as read_only"
    );
    assert.deepEqual(isolation.rows[0], { level: "repeatable read", read_only: "on" });
    const { orders: [first] } = await loadOrders(strapi, trx, { orderId: row.id }, NOW);
    assert.deepEqual([first.disposition, first.status], [DISPOSITION.draft, CONFIRMED]);
    assert.deepEqual(await changedOrders(strapi, [first]), new Set());

    await registerShipment(row);

    const { orders: [again] } = await loadOrders(strapi, trx, { orderId: row.id }, NOW);
    assert.deepEqual(again, first);
    assert.deepEqual(await changedOrders(strapi, [first]), new Set([first.orderId]));
    await assert.rejects(
      trx(ordersTable).where("id", row.id).update({ status: CANCELLED }),
      (error) => error.code === "25006"
    );
    return first;
  });
  assert.equal((await f.orderRow(row)).status, CONFIRMED);
  await assert.rejects(
    strapi.db.transaction(() => readSnapshot(strapi, (trx) => loadOrders(strapi, trx, { orderId: row.id }, NOW))),
    /cannot join an open transaction/
  );
  assert.deepEqual(await changedOrders(strapi, [order]), new Set([order.orderId]));
  assert.deepEqual(markChanged(order), {
    ...order,
    disposition: DISPOSITION.review,
    reason: ORDER_REASON.changed,
    lines: [],
  });
  assert.equal(order.lines.length, 1);

  const fresh = await byId(row);
  assert.deepEqual(
    [fresh.status, fresh.statusChangedAt, fresh.disposition, fresh.reason, fresh.lines],
    [CONFIRMED, order.statusChangedAt, DISPOSITION.review, ORDER_REASON.shipmentRegistered, order.lines]
  );
  assert.notEqual(fresh.revision, order.revision);
  assert.deepEqual(await changedOrders(strapi, [fresh]), new Set());

  const tracked = await insert();
  await outside.query(`insert into ${TRACKING} (order_id, total, version) values ($1, 1, 7)`, [tracked.id]);
  const awaiting = await readSnapshot(strapi, async (trx) => {
    const { orders: [seen] } = await loadOrders(strapi, trx, { orderId: tracked.id }, NOW);
    await addShipment(tracked);
    return seen;
  });
  assert.deepEqual([awaiting.disposition, awaiting.reason], [DISPOSITION.draft, null]);
  assert.equal(await trackingVersion(tracked), 7);
  assert.deepEqual(await changedOrders(strapi, [awaiting]), new Set([tracked.id]));
  const registered = await byId(tracked);
  assert.deepEqual([registered.disposition, registered.reason], [DISPOSITION.review, ORDER_REASON.shipmentRegistered]);

  const table = `"${ordersTable}"`;
  const concurrent = {
    "replaced shipment number": (id) =>
      outside.query(`update ${TRACKING} set version = version + 1 where order_id = $1`, [id]),
    "removed shipment": async (id) => {
      await outside.query(`delete from ${SHIPMENTS} where order_id = $1`, [id]);
      await outside.query(`update ${TRACKING} set version = version + 1, total = 0 where order_id = $1`, [id]);
    },
    "removed shipment under the same tracking version": (id) =>
      outside.query(`delete from ${SHIPMENTS} where order_id = $1`, [id]),
    cancellation: (id) =>
      outside.query(
        `update ${table} set status = $2, status_changed_at = status_changed_at + interval '1 minute' where id = $1`,
        [id, CANCELLED]
      ),
    "status time only": (id) =>
      outside.query(`update ${table} set status_changed_at = status_changed_at + interval '1 microsecond' where id = $1`, [id]),
    "edited items": (id) =>
      outside.query(`update ${table} set "order" = $2 where id = $1`, [id, JSON.stringify([item(3)])]),
    "first tracked edit": (id) =>
      outside.query(`update ${table} set original_items = "order" where id = $1`, [id]),
    "partial refund": (id) => outside.query(`update ${table} set refund = 'partial' where id = $1`, [id]),
    "released reserve": (id) => outside.query(`update ${table} set stock_reserved = false where id = $1`, [id]),
    "touched row": (id) =>
      outside.query(`update ${table} set updated_at = updated_at + interval '1 microsecond' where id = $1`, [id]),
    deletion: (id) => outside.query(`delete from ${table} where id = $1`, [id]),
  };
  for (const [label, write] of Object.entries(concurrent)) {
    const target = await insert();
    await registerShipment(target);
    const quiet = await insert();
    const seen = await readSnapshot(strapi, async (trx) => {
      const orders = [];
      for (const { id } of [target, quiet]) {
        orders.push((await loadOrders(strapi, trx, { orderId: id }, NOW)).orders[0]);
      }
      await write(target.id);
      return orders;
    });
    const { result: changed, queries } = await captureQueries(() => changedOrders(strapi, seen));
    assert.deepEqual(changed, new Set([target.id]), label);
    assert.equal(queries.length, 1, label);
    assert.doesNotMatch(queries[0], PRIVATE_COLUMNS, label);
  }

  await f.orders().delete();
  const paged = [];
  for (let index = 0; index < 3; index += 1) paged.push(await insert());
  const page = await load({ confirmedToday: true });
  await outside.query(`update ${table} set status = $2 where id = $1`, [paged[1].id, SHIPPED]);
  const changedOnPage = await changedOrders(strapi, page.orders);
  assert.equal(changedOnPage.has(paged[1].id), true);
  assert.equal(changedOnPage.has(paged[0].id), false);
  assert.deepEqual(await changedOrders(strapi, []), new Set());
});
