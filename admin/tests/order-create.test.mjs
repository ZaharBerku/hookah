import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";
import {
  CANCELLED,
  ORDER_UID,
  PROCESSING,
  PRODUCT_UID,
  assertRejected,
  captureErrorLogs,
  createOrderFixtures,
} from "./order-fixtures.mjs";
import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const {
  RESERVATION_CLOCK,
  RESERVATION_MAX_AGE_MS,
  reserveStockForOrder,
} = require("../src/api/order/utils/order-stock.js");
const {
  assertStatusColumnKept,
} = require("../src/api/order/utils/status-column.js");
const orderApi = require("../src/api/order/index.js");

let app;
let strapi;
let f;

before(async () => {
  app = await startStrapi({ name: "order_create" });
  strapi = app.strapi;
  f = createOrderFixtures(strapi);
});
after(() => app?.stop());

const publishedUkRow = async (product) =>
  (await f.rowsOf(product.documentId)).find(
    (row) => row.locale === "uk" && row.published_at !== null
  );

const withReservationTaking = async (elapsedMs, action) => {
  const original = RESERVATION_CLOCK.now;
  const startedAt = Date.now();
  let calls = 0;
  RESERVATION_CLOCK.now = () => startedAt + (calls++ === 0 ? 0 : elapsedMs);
  try {
    return await action();
  } finally {
    RESERVATION_CLOCK.now = original;
  }
};

test("sufficient stock decrements every row once and stores published values", async () => {
  const bamboo = await f.catalog.bamboo();
  const coal = await f.catalog.coal();
  const { data } = await f.createOrder([
    {
      compositeId: bamboo.compositeId,
      quantity: 2,
      name: "hacked",
      price: 1,
      discount: 99,
      numberOf: 1000,
    },
    { compositeId: coal.compositeId, quantity: 1 },
  ]);
  assert.deepEqual(await f.stock(bamboo), [3, 3, 3, 3]);
  assert.deepEqual(await f.stock(coal), [1, 1, 1, 1]);
  const expected = [
    {
      id: (await publishedUkRow(bamboo)).id,
      compositeId: bamboo.compositeId,
      odId: bamboo.odId,
      name: "Bamboo",
      price: 300,
      discount: 10,
      quantity: 2,
      category: "tobacco",
    },
    {
      id: (await publishedUkRow(coal)).id,
      compositeId: coal.compositeId,
      odId: coal.odId,
      name: "Coal",
      price: 100,
      discount: 0,
      quantity: 1,
      category: "coal",
    },
  ].sort((a, b) => (a.compositeId < b.compositeId ? -1 : 1));
  assert.deepEqual(data.order, expected);
  assert.deepEqual(await f.storedItems(data), expected);
  assert.equal(data.promocode, null);
  assert.equal(data.promocodeDiscount, 0);
  assert.equal(await f.isReserved(data), true);
});

test("stock moves on the uk and ru rows of both the draft and the published version", async () => {
  const coal = await f.catalog.coal();
  const rows = await f.rowsOf(coal.documentId);
  assert.deepEqual(
    rows
      .map((row) => `${row.locale}:${row.published_at ? "published" : "draft"}`)
      .sort(),
    ["ru:draft", "ru:published", "uk:draft", "uk:published"]
  );
  assert.ok(rows.every((row) => row.composite_id === coal.compositeId));
  await f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]);
  assert.deepEqual(await f.stock(coal), [1, 1, 1, 1]);
});

test("ordering exactly the remaining stock leaves zero", async () => {
  const coal = await f.catalog.coal();
  await f.createOrder([{ compositeId: coal.compositeId, quantity: 2 }]);
  assert.deepEqual(await f.stock(coal), [0, 0, 0, 0]);
});

test("insufficient stock rejects, leaves no order row and changes nothing", async () => {
  const coal = await f.catalog.coal();
  const orders = await f.orderCount();
  const error = await assertRejected(
    f.createOrder([{ compositeId: coal.compositeId, quantity: 3 }]),
    "OUT_OF_STOCK"
  );
  assert.deepEqual(error.details.items, [
    {
      compositeId: coal.compositeId,
      odId: coal.odId,
      name: "Coal",
      requested: 3,
      available: 2,
    },
  ]);
  assert.deepEqual(await f.stock(coal), [2, 2, 2, 2]);
  assert.equal(await f.orderCount(), orders);
});

test("a short item rolls back the rest of a multi-item order", async () => {
  const bamboo = await f.catalog.bamboo();
  const coal = await f.catalog.coal();
  const orders = await f.orderCount();
  const error = await assertRejected(
    f.createOrder([
      { compositeId: bamboo.compositeId, quantity: 1 },
      { compositeId: coal.compositeId, quantity: 5 },
    ]),
    "OUT_OF_STOCK"
  );
  assert.deepEqual(
    error.details.items.map((item) => item.compositeId),
    [coal.compositeId]
  );
  assert.deepEqual(await f.stock(bamboo), [5, 5, 5, 5]);
  assert.deepEqual(await f.stock(coal), [2, 2, 2, 2]);
  assert.equal(await f.orderCount(), orders);
});

test("every unavailable product is reported together", async () => {
  const bamboo = await f.catalog.bamboo();
  const coal = await f.catalog.coal();
  const error = await assertRejected(
    f.createOrder([
      { compositeId: bamboo.compositeId, quantity: 9 },
      { compositeId: coal.compositeId, quantity: 5 },
    ]),
    "OUT_OF_STOCK"
  );
  assert.deepEqual(
    error.details.items.map((item) => item.compositeId),
    [bamboo.compositeId, coal.compositeId].sort()
  );
});

test("a missing product and a short product are reported together", async () => {
  const bamboo = await f.catalog.bamboo();
  const coal = await f.catalog.coal();
  const orders = await f.orderCount();
  const error = await assertRejected(
    f.createOrder([
      { compositeId: coal.compositeId, quantity: 3 },
      { compositeId: "unknown", quantity: 1 },
      { compositeId: bamboo.compositeId, quantity: 1 },
    ]),
    "OUT_OF_STOCK"
  );
  assert.deepEqual(error.details.items, [
    {
      compositeId: coal.compositeId,
      odId: coal.odId,
      name: "Coal",
      requested: 3,
      available: 2,
    },
    {
      compositeId: "unknown",
      odId: null,
      name: null,
      requested: 1,
      available: 0,
      missing: true,
    },
  ]);
  assert.deepEqual(await f.stock(coal), [2, 2, 2, 2]);
  assert.deepEqual(await f.stock(bamboo), [5, 5, 5, 5]);
  assert.equal(await f.orderCount(), orders);
});

test("negative or unknown products cannot be ordered and stay untouched", async () => {
  const gone = await f.catalog.ukOnly();
  await f.setStock(gone, -3);
  await assertRejected(
    f.createOrder([{ compositeId: gone.compositeId, quantity: 1 }]),
    "OUT_OF_STOCK"
  );
  await assertRejected(
    f.createOrder([{ compositeId: "unknown", quantity: 1 }]),
    "OUT_OF_STOCK"
  );
  assert.deepEqual(await f.stock(gone), [-3, -3]);
});

test("a product that exists only as a draft cannot be ordered", async () => {
  const draft = await f.createProduct({
    name: "Draft only",
    ruName: "Черновик",
    stock: 7,
    publish: false,
  });
  const orders = await f.orderCount();
  const byCompositeId = await assertRejected(
    f.createOrder([{ compositeId: draft.compositeId, quantity: 1 }]),
    "OUT_OF_STOCK"
  );
  assert.equal(byCompositeId.details.items[0].missing, true);
  const byOdId = await assertRejected(
    f.createOrder([{ odId: draft.odId, quantity: 1 }]),
    "OUT_OF_STOCK"
  );
  assert.equal(byOdId.details.items[0].missing, true);
  assert.deepEqual(await f.stock(draft), [7, 7]);
  assert.equal(await f.orderCount(), orders);
});

test("an unpublished draft price, name or stock never reaches the order", async () => {
  const bamboo = await f.catalog.bamboo();
  await strapi.documents(PRODUCT_UID).update({
    documentId: bamboo.documentId,
    locale: "uk",
    data: { name: "Draft name", price: 999, discount: "50" },
  });
  const draftRows = (await f.rowsOf(bamboo.documentId)).filter(
    (row) => row.published_at === null
  );
  assert.ok(draftRows.every((row) => Number(row.price) === 999));
  const { data } = await f.createOrder([
    { compositeId: bamboo.compositeId, quantity: 1 },
  ]);
  assert.equal(data.order[0].name, "Bamboo");
  assert.equal(data.order[0].price, 300);
  assert.equal(data.order[0].discount, 10);
  assert.equal(data.order[0].id, (await publishedUkRow(bamboo)).id);
  assert.deepEqual(await f.stock(bamboo), [4, 4, 4, 4]);
});

test("a product published only in ru is ordered under its ru name", async () => {
  const product = await f.createProduct({
    name: "Hidden uk",
    stock: 3,
    publish: false,
  });
  await strapi.documents(PRODUCT_UID).update({
    documentId: product.documentId,
    locale: "ru",
    data: {
      name: "Видимый ru",
      slug: `visible-ru-${process.pid}-${Date.now()}`,
      product: [{ __component: "products.coal" }],
    },
    status: "published",
  });
  const { data } = await f.createOrder([
    { compositeId: product.compositeId, quantity: 1 },
  ]);
  assert.equal(data.order[0].name, "Видимый ru");
  const rows = await f.rowsOf(product.documentId);
  assert.equal(rows.length, 3);
  assert.deepEqual(await f.stock(product), [2, 2, 2]);
});

test("concurrent orders never oversell and leave no orphan orders", async () => {
  const bamboo = await f.catalog.bamboo();
  const orders = await f.orderCount();
  const results = await Promise.allSettled(
    Array.from({ length: 4 }, () =>
      f.createOrder([{ compositeId: bamboo.compositeId, quantity: 2 }])
    )
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 2);
  assert.deepEqual(await f.stock(bamboo), [1, 1, 1, 1]);
  assert.equal(await f.orderCount(), orders + 2);
});

test("ten concurrent two-item orders for two units: two succeed, eight are out of stock", async () => {
  const bamboo = await f.catalog.bamboo();
  const coal = await f.catalog.coal();
  const orders = await f.orderCount();
  const results = await Promise.allSettled(
    Array.from({ length: 10 }, (_, index) =>
      f.createOrder(
        index % 2
          ? [
              { compositeId: bamboo.compositeId, quantity: 1 },
              { compositeId: coal.compositeId, quantity: 1 },
            ]
          : [
              { compositeId: coal.compositeId, quantity: 1 },
              { compositeId: bamboo.compositeId, quantity: 1 },
            ]
      )
    )
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 2);
  const rejections = results.filter((r) => r.status === "rejected");
  assert.equal(rejections.length, 8);
  for (const { reason } of rejections) {
    assert.equal(reason.details?.code, "OUT_OF_STOCK", reason.message);
  }
  assert.deepEqual(await f.stock(coal), [0, 0, 0, 0]);
  assert.deepEqual(await f.stock(bamboo), [3, 3, 3, 3]);
  assert.equal(await f.orderCount(), orders + 2);
});

test("duplicate lines for one product are summed before the stock check", async () => {
  const coal = await f.catalog.coal();
  await assertRejected(
    f.createOrder([
      { compositeId: coal.compositeId, quantity: 1 },
      { compositeId: coal.compositeId, quantity: 2 },
    ]),
    "OUT_OF_STOCK"
  );
  assert.deepEqual(await f.stock(coal), [2, 2, 2, 2]);
});

test("an odId reference resolves to the same product as its compositeId", async () => {
  const bamboo = await f.catalog.bamboo();
  const { data } = await f.createOrder([
    { odId: String(bamboo.odId), quantity: 1 },
    { compositeId: bamboo.compositeId, quantity: 1 },
  ]);
  assert.equal(data.order.length, 1);
  assert.equal(data.order[0].quantity, 2);
  assert.deepEqual(await f.stock(bamboo), [3, 3, 3, 3]);
});

test("an odId shared by several published products is rejected and compositeId still works", async () => {
  const bamboo = await f.catalog.bamboo();
  const twin = await f.catalog.ukOnly(5);
  await f
    .products()
    .where("document_id", twin.documentId)
    .update({ od_id: bamboo.odId });
  const error = await assertRejected(
    f.createOrder([{ odId: bamboo.odId, quantity: 1 }]),
    "INVALID_ORDER"
  );
  assert.match(
    error.message,
    new RegExp(`odId ${bamboo.odId} matches several products`)
  );
  assert.deepEqual(await f.stock(bamboo), [5, 5, 5, 5]);
  assert.deepEqual(await f.stock(twin), [5, 5]);
  await f.createOrder([{ compositeId: twin.compositeId, quantity: 1 }]);
  assert.deepEqual(await f.stock(twin), [4, 4]);
});

test("malformed items and oversized orders are rejected without touching stock", async () => {
  const bamboo = await f.catalog.bamboo();
  const id = bamboo.compositeId;
  const orders = await f.orderCount();
  const invalid = [
    undefined,
    [],
    "x",
    [{ compositeId: id, quantity: 0 }],
    [{ compositeId: id, quantity: -1 }],
    [{ compositeId: id, quantity: 1.5 }],
    [{ compositeId: id, quantity: "1" }],
    [{ compositeId: id, quantity: 21 }],
    [{ quantity: 1 }],
    [{ odId: "abc", quantity: 1 }],
    [{ compositeId: "", quantity: 1 }],
    [{ compositeId: 5, quantity: 1 }],
    Array.from({ length: 21 }, () => ({ compositeId: id, quantity: 1 })),
    [
      { compositeId: id, quantity: 15 },
      { compositeId: id, quantity: 15 },
    ],
  ];
  for (const order of invalid) {
    await assertRejected(f.createOrder(order), "INVALID_ORDER");
  }
  assert.deepEqual(await f.stock(bamboo), [5, 5, 5, 5]);
  assert.equal(await f.orderCount(), orders);
});

test("twenty lines of twenty units are accepted as the upper bound", async () => {
  const products = [];
  for (let index = 0; index < 20; index += 1) {
    products.push(await f.catalog.ukOnly(100));
  }
  const { data } = await f.createOrder(
    products.map(({ compositeId }) => ({ compositeId, quantity: 20 }))
  );
  assert.equal(data.order.length, 20);
  assert.ok(data.order.every((item) => item.quantity === 20));
  for (const product of products) {
    assert.deepEqual(await f.stock(product), [80, 80], product.compositeId);
  }
});

test("products without an odId can be ordered, reserved and restocked by compositeId", async () => {
  const legacyA = await f.createProduct({
    name: "Legacy A",
    ruName: "Legacy A ru",
    stock: 4,
  });
  const legacyB = await f.catalog.ukOnly(4);
  for (const product of [legacyA, legacyB]) {
    await f
      .products()
      .where("document_id", product.documentId)
      .update({ od_id: null });
  }
  const order = await f.createOrder([
    { compositeId: legacyA.compositeId, quantity: 3 },
  ]);
  assert.equal(order.data.order[0].odId, null);
  assert.deepEqual(await f.stock(legacyA), [1, 1, 1, 1]);
  assert.deepEqual(await f.stock(legacyB), [4, 4]);
  await f.updateOrder(order, { orderStatus: CANCELLED });
  assert.deepEqual(await f.stock(legacyA), [4, 4, 4, 4]);
  assert.deepEqual(await f.stock(legacyB), [4, 4]);
  await assertRejected(
    f.createOrder([{ compositeId: legacyA.compositeId, quantity: 5 }]),
    "OUT_OF_STOCK"
  );
  assert.deepEqual(await f.stock(legacyA), [4, 4, 4, 4]);
  assert.deepEqual(await f.stock(legacyB), [4, 4]);
});

test("invalid contact fields are rejected before anything is reserved", async () => {
  const bamboo = await f.catalog.bamboo();
  const orders = await f.orderCount();
  const items = [{ compositeId: bamboo.compositeId, quantity: 1 }];
  for (const extra of [
    { address: "a".repeat(1001) },
    { department: "d".repeat(1001) },
  ]) {
    await assertRejected(f.createOrder(items, extra), "INVALID_ORDER");
  }
  for (const extra of [
    { name: "x".repeat(256) },
    { lastName: "x".repeat(256) },
    { phoneNumber: "1".repeat(256) },
    { street: "s".repeat(256) },
    { house: "h".repeat(256) },
    { apartment: "a".repeat(256) },
    { idempotencyKey: "k".repeat(256) },
  ]) {
    await assert.rejects(f.createOrder(items, extra), {
      name: "ValidationError",
      message: /must be at most 255 characters/,
    });
  }
  for (const extra of [{ name: 5 }, { department: {} }]) {
    await assert.rejects(f.createOrder(items, extra));
  }
  for (const data of [{ name: "x".repeat(256) }, { street: "s".repeat(256) }]) {
    await assertRejected(
      strapi.db.query(ORDER_UID).create({ data: { ...data, order: items } }),
      "INVALID_ORDER"
    );
  }
  await assert.rejects(f.createOrder(items, { deliveryType: "drone" }));
  assert.deepEqual(await f.stock(bamboo), [5, 5, 5, 5]);
  assert.equal(await f.orderCount(), orders);
});

test("a courier order stores its delivery type and address next to the reservation", async () => {
  const bamboo = await f.catalog.bamboo();
  const order = await f.createOrder(
    [{ compositeId: bamboo.compositeId, quantity: 1 }],
    { deliveryType: "courier", street: "Khreshchatyk", house: "22", apartment: null }
  );
  const row = await f.orderRow(order);
  assert.deepEqual(
    [row.delivery_type, row.street, row.house, row.apartment, row.department],
    ["courier", "Khreshchatyk", "22", null, null]
  );
  assert.equal(await f.isReserved(order), true);
});

test("a repeated idempotency key creates nothing and reserves nothing", async () => {
  const bamboo = await f.catalog.bamboo();
  const items = [{ compositeId: bamboo.compositeId, quantity: 1 }];
  const key = `same-key-${Date.now()}`;
  await f.createOrder(items, { idempotencyKey: key });
  const orders = await f.orderCount();
  await assert.rejects(
    f.createOrder(items, { idempotencyKey: key }),
    /unique/i
  );
  assert.deepEqual(await f.stock(bamboo), [4, 4, 4, 4]);
  assert.equal(await f.orderCount(), orders);
});

test("concurrent creates with one idempotency key produce one order and reserve once", async () => {
  const bamboo = await f.catalog.bamboo();
  const items = [{ compositeId: bamboo.compositeId, quantity: 1 }];
  const key = `race-key-${Date.now()}`;
  const results = await Promise.allSettled(
    Array.from({ length: 6 }, () =>
      f.createOrder(items, { idempotencyKey: key })
    )
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.deepEqual(await f.stock(bamboo), [4, 4, 4, 4]);
  assert.equal((await f.orders().where("idempotency_key", key)).length, 1);
});

test("orders without an idempotency key can coexist", async () => {
  const coal = await f.catalog.coal();
  const items = [{ compositeId: coal.compositeId, quantity: 1 }];
  const first = await f.createOrder(items);
  const second = await f.createOrder(items);
  await f.insertOrder({ status: PROCESSING });
  assert.notEqual(first.id, second.id);
  assert.deepEqual(await f.stock(coal), [0, 0, 0, 0]);
});

test("the order status is stored in the status column and a schema that would move it refuses to start", async () => {
  const { tableName, attributes } = strapi.db.metadata.get(ORDER_UID);
  assert.equal(attributes.orderStatus.columnName, "status");
  const hasColumn = (column) =>
    strapi.db.getSchemaConnection().hasColumn(tableName, column);
  assert.equal(await hasColumn("status"), true);
  assert.equal(await hasColumn("order_status"), false);
  await assertStatusColumnKept(strapi);
  attributes.orderStatus.columnName = "order_status";
  try {
    await assert.rejects(
      assertStatusColumnKept(strapi),
      /Refusing to start: .* drop that column/
    );
  } finally {
    attributes.orderStatus.columnName = "status";
  }
});

/** Runs what the order API does after schema sync, against `db`, and returns what it logged. */
const checkAfterSync = async (db = strapi.db) => {
  const logged = [];
  const log = (level) => (message) => logged.push([level, message]);
  const handlers = [];
  orderApi.register({
    strapi: {
      db,
      documents: { use() {} },
      hook: (name) => ({ register: (handler) => name === "strapi::content-types.afterSync" && handlers.push(handler) }),
      log: { error: log("error"), warn: log("warn"), info: log("info") },
    },
  });
  assert.equal(handlers.length, 1);
  await handlers[0]();
  return logged;
};

test("a missing unique index on the order key is reported at boot, a present one is not", { skip: SKIP_REASON }, async () => {
  const missing = [
    [
      "error",
      "Order key index missing: orders.idempotency_key has no full unique index in the database, so repeated order submissions can create duplicate orders",
    ],
  ];
  const db = strapi.db.connection;
  assert.deepEqual(await checkAfterSync(), []);
  await db.raw("alter table orders drop constraint orders_idempotency_key_uq");
  try {
    assert.deepEqual(await checkAfterSync(), missing);
    for (const definition of [
      "index order_key_probe on orders (idempotency_key)",
      "unique index order_key_probe on orders (idempotency_key, id)",
      "unique index order_key_probe on orders (id, idempotency_key)",
      "unique index order_key_probe on orders (lower(idempotency_key))",
      "unique index order_key_probe on orders (idempotency_key) where id > 0",
    ]) {
      await db.raw(`create ${definition}`);
      assert.deepEqual(await checkAfterSync(), missing, definition);
      await db.raw("drop index order_key_probe");
    }
    await db.raw("create schema order_key_probe");
    await db.raw("create table order_key_probe.orders (idempotency_key text unique)");
    assert.deepEqual(await checkAfterSync(), missing);

    await db.raw("create unique index order_key_probe on orders (idempotency_key)");
    assert.deepEqual(await checkAfterSync(), []);
    await db.raw("drop index order_key_probe");
    await db.raw("alter table orders add constraint order_key_probe unique (idempotency_key)");
    assert.deepEqual(await checkAfterSync(), []);
  } finally {
    await db.raw("drop schema if exists order_key_probe cascade");
    await db.raw("alter table orders drop constraint if exists order_key_probe");
    await db.raw("drop index if exists order_key_probe");
    await db.raw("alter table orders add constraint orders_idempotency_key_uq unique (idempotency_key)");
  }
  assert.deepEqual(await checkAfterSync(), []);
});

test("a failed check of the order key index only warns, and other databases skip it", async () => {
  const broken = (client) => ({
    metadata: strapi.db.metadata,
    dialect: { client },
    getSchemaName: () => "public",
    connection: {
      raw: () => {
        throw new Error("no connection");
      },
    },
  });
  assert.deepEqual(await checkAfterSync(broken("postgres")), [["warn", "Order key index not checked: Error"]]);
  const rejected = {
    ...broken("postgres"),
    connection: { raw: () => strapi.db.connection.raw("select no_such_column from orders") },
  };
  const code = SKIP_REASON ? "SQLITE_ERROR" : "42703";
  assert.deepEqual(await checkAfterSync(rejected), [["warn", `Order key index not checked: ${code}`]]);
  assert.deepEqual(await checkAfterSync(broken("sqlite")), []);
});

test("an order created as cancelled does not reserve stock until it is restored", async () => {
  const coal = await f.catalog.coal();
  const order = await f.createOrder(
    [{ compositeId: coal.compositeId, quantity: 1 }],
    {
      orderStatus: CANCELLED,
    }
  );
  assert.deepEqual(await f.stock(coal), [2, 2, 2, 2]);
  assert.equal(await f.isReserved(order), false);
  await f.updateOrder(order, { orderStatus: PROCESSING });
  assert.equal(await f.isReserved(order), true);
  assert.deepEqual(await f.stock(coal), [1, 1, 1, 1]);
});

test("the reserved flag follows the reservation and cannot be written by clients", async () => {
  const coal = await f.catalog.coal();
  const order = await f.createOrder(
    [{ compositeId: coal.compositeId, quantity: 1 }],
    {
      stockReserved: true,
    }
  );
  assert.equal(await f.isReserved(order), true);
  assert.deepEqual(await f.stock(coal), [1, 1, 1, 1]);
  await f.updateOrder(order, { stockReserved: false });
  assert.equal(await f.isReserved(order), true);
  const cancelled = await f.createOrder(
    [{ compositeId: coal.compositeId, quantity: 1 }],
    { orderStatus: CANCELLED, stockReserved: true }
  );
  assert.equal(await f.isReserved(cancelled), false);
});

test("a failed compensating delete is logged, keeps the original error and still leaves no row", async () => {
  const coal = await f.catalog.coal();
  const orders = await f.orderCount();
  const query = strapi.db.query.bind(strapi.db);
  strapi.db.query = (uid) => {
    const repository = query(uid);
    if (uid !== ORDER_UID) return repository;
    return {
      ...repository,
      delete: async () => {
        throw new Error("delete failed");
      },
    };
  };
  const logs = captureErrorLogs(strapi);
  let orphan;
  try {
    await assertRejected(
      f.createOrder([{ compositeId: coal.compositeId, quantity: 3 }]),
      "OUT_OF_STOCK"
    );
    await assertRejected(
      query(ORDER_UID).create({
        data: {
          name: "Orphan",
          order: [{ compositeId: coal.compositeId, quantity: 3 }],
        },
      }),
      "OUT_OF_STOCK"
    );
    orphan = await f.orders().where("name", "Orphan").first();
  } finally {
    strapi.db.query = query;
    logs.restore();
  }
  assert.match(
    logs.logged[0][0],
    /Order \d+ could not be removed after its stock reservation failed, so it is gone only if the surrounding transaction rolls back/
  );
  assert.equal(
    logs.logged[1][0],
    `Order ${orphan.id} was created without reserved stock`
  );
  await f.orders().where("id", orphan.id).delete();
  assert.equal(await f.orderCount(), orders);
  assert.deepEqual(await f.stock(coal), [2, 2, 2, 2]);
});

test("a valid promocode discounts only its categories", async () => {
  const bamboo = await f.catalog.bamboo();
  const coal = await f.catalog.coal();
  const { tobacco } = await f.sharedRecords();
  const promocode = await f.createPromocode({
    categories: [tobacco.documentId],
  });
  const { data } = await f.createOrder(
    [
      { compositeId: bamboo.compositeId, quantity: 1 },
      { compositeId: coal.compositeId, quantity: 1 },
    ],
    { promocode: promocode.name }
  );
  const discounts = Object.fromEntries(
    data.order.map((item) => [item.compositeId, item.discount])
  );
  assert.deepEqual(discounts, {
    [bamboo.compositeId]: 20,
    [coal.compositeId]: 0,
  });
  assert.equal(data.promocode, promocode.name);
  assert.equal(data.promocodeDiscount, 20);
  assert.deepEqual(
    Object.fromEntries(
      (await f.storedItems(data)).map((item) => [
        item.compositeId,
        item.category,
      ])
    ),
    { [bamboo.compositeId]: "tobacco", [coal.compositeId]: "coal" }
  );
});

test("a product without a category is stored with a null category", async () => {
  const loose = await f.createProduct({ name: "Loose", category: null });
  const { data } = await f.createOrder([
    { compositeId: loose.compositeId, quantity: 1 },
  ]);
  assert.equal(data.order[0].category, null);
  assert.equal(data.order[0].price, 100);
  assert.equal(await f.isReserved(data), true);
});

test("invalid promocodes reject the order and leave stock alone", async () => {
  const bamboo = await f.catalog.bamboo();
  const orders = await f.orderCount();
  const expired = await f.createPromocode({
    dateEnd: "2020-02-01T00:00:00.000Z",
  });
  const used = await f.createPromocode({ numberOfUses: 0 });
  const big = await f.createPromocode({ minAmount: 100000 });
  const draft = await strapi.documents("api::promocode.promocode").create({
    data: {
      name: `DRAFT-${Date.now()}`,
      discount: 20,
      dateStart: "2020-01-01T00:00:00.000Z",
      dateEnd: "2999-01-01T00:00:00.000Z",
      numberOfUses: 5,
    },
  });
  for (const promocode of [
    expired.name,
    used.name,
    big.name,
    draft.name,
    "MISSING",
  ]) {
    await assertRejected(
      f.createOrder([{ compositeId: bamboo.compositeId, quantity: 1 }], {
        promocode,
      }),
      "PROMOCODE_INVALID"
    );
  }
  await assert.rejects(
    f.createOrder([{ compositeId: bamboo.compositeId, quantity: 1 }], {
      promocode: 5,
    })
  );
  assert.deepEqual(await f.stock(bamboo), [5, 5, 5, 5]);
  assert.equal(await f.orderCount(), orders);
});

test("new orders start without a notification timestamp and keep the last name", async () => {
  const coal = await f.catalog.coal();
  const order = await f.createOrder(
    [{ compositeId: coal.compositeId, quantity: 1 }],
    {
      lastName: "Petrenko",
      notifiedAt: new Date(),
    }
  );
  const row = await f.orderRow(order);
  assert.equal(row.last_name, "Petrenko");
  assert.equal(row.notify_claimed_at, null);
});

test("a reservation that takes too long is rolled back and one in time is kept", async () => {
  assert.equal(RESERVATION_MAX_AGE_MS, 90 * 1000);
  const coal = await f.catalog.coal();
  const orders = await f.orderCount();
  await withReservationTaking(RESERVATION_MAX_AGE_MS + 5000, () =>
    assertRejected(
      f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]),
      "STOCK_BUSY"
    )
  );
  assert.equal(await f.orderCount(), orders);
  assert.deepEqual(await f.stock(coal), [2, 2, 2, 2]);
  const order = await withReservationTaking(
    RESERVATION_MAX_AGE_MS - 30000,
    () => f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }])
  );
  assert.equal(await f.isReserved(order), true);
  assert.deepEqual(await f.stock(coal), [1, 1, 1, 1]);
});

test("the reservation time limit does not depend on the stored creation time", async () => {
  const coal = await f.catalog.coal();
  const order = await f.createOrder(
    [{ compositeId: coal.compositeId, quantity: 1 }],
    {
      createdAt: new Date(Date.now() - 3600 * 1000),
    }
  );
  assert.equal(await f.isReserved(order), true);
  assert.deepEqual(await f.stock(coal), [1, 1, 1, 1]);
});

test("lock timeouts, cancelled statements and deadlocks reject the order as busy", async () => {
  const coal = await f.catalog.coal();
  const orders = await f.orderCount();
  const savepoint = strapi.db.savepoint;
  try {
    for (const code of ["55P03", "57014", "40P01"]) {
      strapi.db.savepoint = () =>
        Promise.reject(Object.assign(new Error("busy"), { code }));
      await assertRejected(
        f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]),
        "STOCK_BUSY"
      );
      assert.equal(await f.orderCount(), orders, code);
      assert.deepEqual(await f.stock(coal), [2, 2, 2, 2]);
    }
  } finally {
    strapi.db.savepoint = savepoint;
  }
});

test("a create outside a Document Service transaction reserves in its own and cleans up on failure", async () => {
  const coal = await f.catalog.coal();
  const orders = await f.orderCount();
  const created = await strapi.db.query(ORDER_UID).create({
    data: {
      name: "Direct",
      order: [{ compositeId: coal.compositeId, quantity: 1 }],
    },
  });
  assert.equal(await f.isReserved(created), true);
  assert.deepEqual(await f.stock(coal), [1, 1, 1, 1]);
  await assertRejected(
    strapi.db.query(ORDER_UID).create({
      data: {
        name: "Direct",
        order: [{ compositeId: coal.compositeId, quantity: 2 }],
      },
    }),
    "OUT_OF_STOCK"
  );
  assert.equal(await f.orderCount(), orders + 1);
  assert.deepEqual(await f.stock(coal), [1, 1, 1, 1]);
});

test("a failed create inside a caller's transaction undoes its partial reservation", async () => {
  const bamboo = await f.catalog.bamboo();
  const coal = await f.catalog.coal();
  const [first, second] = [bamboo, coal].sort((a, b) =>
    a.compositeId < b.compositeId ? -1 : 1
  );
  const orders = await f.orderCount();
  const logs = captureErrorLogs(strapi);
  try {
    await strapi.db.transaction(async () => {
      await assertRejected(
        strapi.db.query(ORDER_UID).create({
          data: {
            name: "Caller",
            order: [
              { compositeId: first.compositeId, quantity: 1 },
              { compositeId: second.compositeId, quantity: 9 },
            ],
          },
        }),
        "OUT_OF_STOCK"
      );
    });
  } finally {
    logs.restore();
  }
  assert.deepEqual(logs.logged, []);
  assert.equal(await f.orderCount(), orders);
  assert.deepEqual(await f.stock(bamboo), [5, 5, 5, 5]);
  assert.deepEqual(await f.stock(coal), [2, 2, 2, 2]);
});

test("a create that fails after its reservation leaves no order and no moved stock", async () => {
  const coal = await f.catalog.coal();
  const orders = await f.orderCount();
  await assert.rejects(
    strapi.db.transaction(async () => {
      await strapi.documents(ORDER_UID).create({
        data: {
          name: "Rolled back",
          order: [{ compositeId: coal.compositeId, quantity: 1 }],
        },
      });
      const rows = await strapi.db
        .query(PRODUCT_UID)
        .findMany({ where: { compositeId: coal.compositeId } });
      assert.deepEqual(
        rows.map((row) => row.numberOf),
        [1, 1, 1, 1]
      );
      throw new Error("later step failed");
    }),
    /later step failed/
  );
  assert.equal(await f.orderCount(), orders);
  assert.deepEqual(await f.stock(coal), [2, 2, 2, 2]);
});

test("reserving stock for a row that cannot be found fails loudly", async () => {
  await assert.rejects(
    reserveStockForOrder(strapi, 424242),
    /Order 424242 was not found/
  );
});

test("published_at of Strapi 4 orders is filled before Strapi deletes unpublished rows and a Strapi 5 database is left alone", { skip: SKIP_REASON }, async () => {
  const { keepUnpublishedOrders } = require("../src/api/order/utils/unpublished-orders.js");
  const { hooks } = require("@strapi/utils");
  const coal = await f.catalog.coal();
  const { data } = await f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]);
  const table = strapi.db.metadata.get(ORDER_UID).tableName;
  const rolledBack = new Error("rolled back");
  const row = (db) => db(table).where("id", data.id).first("published_at", "created_at");

  const startOn = async (trx) => {
    const hook = hooks.createAsyncParallelHook();
    const seen = [];
    hook.register(async (context) => seen.push([context.marker, (await row(trx)).published_at]));
    const fake = { hook: () => hook, db: { connection: trx, getSchemaName: () => "public" }, log: { info() {} } };
    keepUnpublishedOrders(fake);
    await hook.call({ marker: "sync" });
    return seen;
  };

  await assert.rejects(
    f.db.transaction(async (trx) => {
      await trx(table).where("id", data.id).update({ published_at: null });
      await trx.raw("alter table ?? rename column document_id to v4_document_id", [table]);
      const [[marker, seenPublishedAt]] = await startOn(trx);
      assert.equal(marker, "sync");
      const filled = await row(trx);
      assert.equal(new Date(seenPublishedAt).getTime(), new Date(filled.created_at).getTime());
      throw rolledBack;
    }),
    rolledBack
  );

  await assert.rejects(
    f.db.transaction(async (trx) => {
      await trx(table).where("id", data.id).update({ published_at: null });
      assert.deepEqual(await startOn(trx), [["sync", null]]);
      throw rolledBack;
    }),
    rolledBack
  );
  assert.notEqual((await row(f.db)).published_at, null);
});

test("an original items snapshot sent by a client is not stored on create", async () => {
  const coal = await f.catalog.coal();
  const order = await f.createOrder(
    [{ compositeId: coal.compositeId, quantity: 1 }],
    { originalItems: [{ name: "x" }] }
  );
  assert.equal((await f.orderRow(order)).original_items, null);
});

test("a cancel reason sent by a client is not stored on create", async () => {
  const coal = await f.catalog.coal();
  const order = await f.createOrder(
    [{ compositeId: coal.compositeId, quantity: 1 }],
    { cancelReason: "supplier_out" }
  );
  assert.equal((await f.orderRow(order)).cancel_reason, null);
});

test("payment marks sent by a client are not stored on create", async () => {
  const coal = await f.catalog.coal();
  const order = await f.createOrder(
    [{ compositeId: coal.compositeId, quantity: 1 }],
    {
      paid: true, refund: "partial", refundAmount: 5, deliveryLoss: 180,
      deliveryLossChangedAt: "2026-01-01T00:00:00.000Z", deliveryLossMessageId: 7,
    }
  );
  const row = await f.orderRow(order);
  for (const column of [
    "paid", "refund", "refund_amount", "delivery_loss", "delivery_loss_changed_at", "delivery_loss_message_id",
  ]) {
    assert.equal(row[column], null, column);
  }
});

test("placement rejects missing or outdated cost confirmations before creating an order or reserving stock", async () => {
  const { quotePromocode } = require("../src/api/order/utils/order-pricing.js");
  const product = await f.createProduct({ name: "Recalculate", price: 200, purchasePrice: 123.45 });
  await f.linkSupplier(product);
  const { coal } = await f.sharedRecords();
  const promo = await f.createPromocode({ usePurchasePrice: true, categories: [coal.documentId] });
  const item = { compositeId: product.compositeId, quantity: 1 };
  const { quoteId } = await quotePromocode(strapi, { name: promo.name, items: [item] });
  const count = await f.orderCount();
  const submit = (promoQuoteId, quantity = 1) =>
    f.createOrder([{ ...item, quantity, promoQuoteId }], { promocode: promo.name });
  await assertRejected(submit(undefined), "PROMOCODE_CHANGED");
  await assertRejected(submit(quoteId, 2), "PROMOCODE_CHANGED");
  await assertRejected(f.createOrder([{ ...item, promoQuoteId: quoteId }]), "PROMOCODE_CHANGED");
  await f.products().where("document_id", product.documentId).update({ purchase_price: 120 });
  await assertRejected(submit(quoteId), "PROMOCODE_CHANGED");
  await f.products().where("document_id", product.documentId).update({ purchase_price: 123.45 });
  strapi.config.set("order-report.packingFee", 30);
  try {
    await assertRejected(submit(quoteId), "PROMOCODE_CHANGED");
  } finally {
    strapi.config.set("order-report.packingFee", 20);
  }
  const publish = (data) => strapi.documents("api::promocode.promocode").update({
    documentId: promo.documentId, status: "published", data,
  });
  await publish({ minAmount: 250 });
  await assertRejected(submit(quoteId), "PROMOCODE_CHANGED");
  await publish({ usePurchasePrice: false, minAmount: 100 });
  await assertRejected(submit(quoteId), "PROMOCODE_CHANGED");
  await publish({ usePurchasePrice: true, numberOfUses: 0 });
  await assertRejected(submit(quoteId), "PROMOCODE_INVALID");
  assert.equal(await f.orderCount(), count);
  assert.deepEqual(await f.stock(product), [2, 2]);
});

test("customer input and cancelled order edits cannot introduce or change cost terms", async () => {
  const { quotePromocode } = require("../src/api/order/utils/order-pricing.js");
  const product = await f.createProduct({ name: "Protected", price: 200, purchasePrice: 123.45, stock: 5 });
  const { coal } = await f.sharedRecords();
  const promo = await f.createPromocode({ usePurchasePrice: true, categories: [coal.documentId] });
  const item = { compositeId: product.compositeId, quantity: 1 };
  const forged = { promoPricing: { status: "cost", packingKop: 1 } };
  const promoTerms = { categoryIds: ["fake"], packingKop: 1 };
  const regular = await f.createOrder([{ ...item, ...forged }], { promoTerms });
  assert.equal(regular.data.promoTerms, null);
  assert.equal(regular.data.order[0].promoPricing, undefined);
  await f.updateOrder(regular, { orderStatus: CANCELLED });
  await assertRejected(f.updateOrder(regular, { order: [{ ...regular.data.order[0], ...forged }] }), "INVALID_ORDER");

  const { quoteId } = await quotePromocode(strapi, { name: promo.name, items: [item] });
  const order = await f.createOrder([{ ...item, promoQuoteId: quoteId }], { promocode: promo.name, promoTerms });
  const terms = { categoryIds: [coal.documentId], packingKop: 2000 };
  assert.deepEqual(order.data.promoTerms, terms);
  const cancelled = await f.updateOrder(order, { orderStatus: CANCELLED, promoTerms, promocode: "Fake", promocodeDiscount: 90 });
  assert.deepEqual(cancelled.promoTerms, terms);
  assert.equal(cancelled.promocode, promo.name);
  assert.equal(cancelled.promocodeDiscount, 0);
  const [stored] = order.data.order;
  for (const change of [forged, { promoPricing: null }, { price: 1 }, { discount: 10 }]) {
    await assertRejected(f.updateOrder(order, { order: [{ ...stored, ...change }] }), "INVALID_ORDER");
  }
  assert.deepEqual(await f.storedItems(order), [stored]);
});

test("confirmation sees a new published price even when placement waited for the publish", { skip: SKIP_REASON }, async () => {
  const { quotePromocode } = require("../src/api/order/utils/order-pricing.js");
  const product = await f.createProduct({ name: "Publishing", price: 200, purchasePrice: 123.45 });
  const { coal } = await f.sharedRecords();
  const promo = await f.createPromocode({ usePurchasePrice: true, categories: [coal.documentId] });
  const item = { compositeId: product.compositeId, quantity: 1 };
  const { quoteId } = await quotePromocode(strapi, { name: promo.name, items: [item] });
  const count = await f.orderCount();
  const ready = Promise.withResolvers();
  const release = Promise.withResolvers();
  const publishing = strapi.db.transaction(async () => {
    await strapi.documents(PRODUCT_UID).update({
      documentId: product.documentId, locale: "uk", status: "published", data: { purchasePrice: 140 },
    });
    ready.resolve();
    await release.promise;
  });
  await Promise.race([ready.promise, publishing]);
  const placement = f.createOrder([{ ...item, promoQuoteId: quoteId }], { promocode: promo.name })
    .then(() => null, (error) => error);
  try {
    const deadline = Date.now() + 5000;
    while (true) {
      const { rows } = await f.db.raw(
        "select 1 from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()"
      );
      if (rows.length) break;
      assert.ok(Date.now() < deadline, "placement did not wait for the publish");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  } finally {
    release.resolve();
    await publishing;
  }
  assert.equal((await placement)?.details?.code, "PROMOCODE_CHANGED");
  assert.equal(await f.orderCount(), count);
  assert.deepEqual(await f.stock(product), [2, 2]);
});
