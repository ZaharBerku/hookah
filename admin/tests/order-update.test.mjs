import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";
import {
  CANCELLED,
  DONE,
  ORDER_UID,
  PROCESSING,
  SHIPPED,
  assertRejected,
  captureErrorLogs,
  createOrderFixtures,
} from "./order-fixtures.mjs";
import { startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const lifecycles = require("../src/api/order/content-types/order/lifecycles.js");
const { RESERVATION_CLOCK } = require("../src/api/order/utils/order-stock.js");

let app;
let strapi;
let f;

before(async () => {
  app = await startStrapi({ name: "order_update" });
  strapi = app.strapi;
  f = createOrderFixtures(strapi);
});
after(() => app?.stop());

const orderOf = async (product, quantity, extra) =>
  f.createOrder([{ compositeId: product.compositeId, quantity }], extra);

test("cancelling restocks once even if saved again", async () => {
  const bamboo = await f.catalog.bamboo();
  const order = await orderOf(bamboo, 2);
  assert.deepEqual(await f.stock(bamboo), [3, 3, 3, 3]);
  await f.updateOrder(order, { orderStatus: CANCELLED });
  assert.deepEqual(await f.stock(bamboo), [5, 5, 5, 5]);
  await f.updateOrder(order, { orderStatus: CANCELLED });
  assert.deepEqual(await f.stock(bamboo), [5, 5, 5, 5]);
  assert.equal(await f.isReserved(order), false);
});

test("cancel, restore and cancel again keeps stock symmetric", async () => {
  const bamboo = await f.catalog.bamboo();
  const order = await orderOf(bamboo, 2);
  await f.updateOrder(order, { orderStatus: CANCELLED });
  assert.deepEqual(await f.stock(bamboo), [5, 5, 5, 5]);
  await f.updateOrder(order, { orderStatus: PROCESSING });
  assert.deepEqual(await f.stock(bamboo), [3, 3, 3, 3]);
  assert.equal(await f.isReserved(order), true);
  await f.updateOrder(order, { orderStatus: CANCELLED });
  assert.deepEqual(await f.stock(bamboo), [5, 5, 5, 5]);
  await f.updateOrder(order, { orderStatus: DONE });
  assert.deepEqual(await f.stock(bamboo), [3, 3, 3, 3]);
  assert.equal(await f.statusOf(order), DONE);
});

test("restoring without enough stock is rejected and the order stays cancelled", async () => {
  const coal = await f.catalog.coal();
  const order = await orderOf(coal, 2);
  await f.updateOrder(order, { orderStatus: CANCELLED });
  await orderOf(coal, 2);
  const error = await assertRejected(
    f.updateOrder(order, { orderStatus: PROCESSING }),
    "OUT_OF_STOCK"
  );
  assert.match(error.message, /Cannot restore the order/);
  assert.match(error.message, /Coal/);
  assert.equal(await f.statusOf(order), CANCELLED);
  assert.equal(await f.isReserved(order), false);
  assert.deepEqual(await f.stock(coal), [0, 0, 0, 0]);
});

test("concurrent cancel saves restock once", async () => {
  const bamboo = await f.catalog.bamboo();
  const order = await orderOf(bamboo, 2);
  await Promise.all([
    f.updateOrder(order, { orderStatus: CANCELLED }),
    f.updateOrder(order, { orderStatus: CANCELLED }),
    f.updateOrder(order, { orderStatus: CANCELLED }),
  ]);
  assert.deepEqual(await f.stock(bamboo), [5, 5, 5, 5]);
});

test("concurrent restore saves reserve once", async () => {
  const bamboo = await f.catalog.bamboo();
  const order = await orderOf(bamboo, 2);
  await f.updateOrder(order, { orderStatus: CANCELLED });
  await Promise.all([
    f.updateOrder(order, { orderStatus: PROCESSING }),
    f.updateOrder(order, { orderStatus: PROCESSING }),
    f.updateOrder(order, { orderStatus: PROCESSING }),
  ]);
  assert.deepEqual(await f.stock(bamboo), [3, 3, 3, 3]);
});

test("other status changes and partial updates do not touch stock", async () => {
  const bamboo = await f.catalog.bamboo();
  const order = await orderOf(bamboo, 2);
  await f.updateOrder(order, { orderStatus: DONE });
  await f.updateOrder(order, { name: "Renamed" });
  await f.updateOrder(order, { orderStatus: PROCESSING });
  assert.deepEqual(await f.stock(bamboo), [3, 3, 3, 3]);
  assert.equal((await f.orderRow(order)).name, "Renamed");
});

test("shipping an order keeps its stock reserved", async () => {
  const bamboo = await f.catalog.bamboo();
  const order = await orderOf(bamboo, 2);
  await f.updateOrder(order, { orderStatus: SHIPPED });
  assert.deepEqual(await f.stock(bamboo), [3, 3, 3, 3]);
  assert.equal(await f.isReserved(order), true);
  await f.updateOrder(order, { orderStatus: DONE });
  assert.deepEqual(await f.stock(bamboo), [3, 3, 3, 3]);
  assert.equal(await f.isReserved(order), true);
});

test("a status change and the other edited fields are saved together", async () => {
  const bamboo = await f.catalog.bamboo();
  const order = await orderOf(bamboo, 2);
  await f.updateOrder(order, {
    orderStatus: CANCELLED,
    address: "New address",
  });
  const row = await f.orderRow(order);
  assert.equal(row.status, CANCELLED);
  assert.equal(row.address, "New address");
  assert.deepEqual(await f.stock(bamboo), [5, 5, 5, 5]);
});

test("a failed restock aborts the status change", async () => {
  const bamboo = await f.catalog.bamboo();
  const order = await orderOf(bamboo, 2);
  const savepoint = strapi.db.savepoint;
  strapi.db.savepoint = () => Promise.reject(new Error("connection lost"));
  try {
    await assert.rejects(
      f.updateOrder(order, { orderStatus: CANCELLED, address: "Lost" }),
      /connection lost/
    );
  } finally {
    strapi.db.savepoint = savepoint;
  }
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.notEqual((await f.orderRow(order)).address, "Lost");
  assert.deepEqual(await f.stock(bamboo), [3, 3, 3, 3]);
});

test("orders stored before compositeId existed are restocked by odId", async () => {
  const bamboo = await f.catalog.bamboo();
  const legacy = await f.catalog.ukOnly(4);
  const order = await f.insertOrder({
    status: PROCESSING,
    order: [
      { id: 1, odId: bamboo.odId, name: "Bamboo", quantity: 2 },
      { id: 6, odId: null, quantity: 1 },
    ],
  });
  await f.updateOrder(order, { orderStatus: CANCELLED });
  assert.deepEqual(await f.stock(bamboo), [7, 7, 7, 7]);
  assert.deepEqual(await f.stock(legacy), [4, 4]);
  assert.equal(await f.isReserved(order), false);
});

test("the status is written under the lock and removed from the outgoing data", async () => {
  const bamboo = await f.catalog.bamboo();
  const order = await orderOf(bamboo, 2);
  const data = { orderStatus: CANCELLED, name: "Renamed" };
  await lifecycles.beforeUpdate({ params: { where: { id: order.id }, data } });
  assert.equal("orderStatus" in data, false);
  assert.equal(data.name, "Renamed");
  assert.equal(await f.statusOf(order), CANCELLED);
  assert.deepEqual(await f.stock(bamboo), [5, 5, 5, 5]);
});

test("racing status saves always leave stock matching the final status", async () => {
  const coal = await f.catalog.coal();
  for (let round = 0; round < 8; round += 1) {
    const order = await orderOf(coal, 1);
    await Promise.all([
      f.updateOrder(order, { orderStatus: CANCELLED }),
      f.updateOrder(order, { orderStatus: DONE }),
      f.updateOrder(order, { orderStatus: PROCESSING }),
    ]);
    const cancelled = (await f.statusOf(order)) === CANCELLED;
    assert.equal(await f.isReserved(order), !cancelled);
    await f.updateOrder(order, { orderStatus: CANCELLED });
    assert.deepEqual(await f.stock(coal), [2, 2, 2, 2]);
  }
});

test("editing the items of an order that is not cancelled is rejected", async () => {
  const bamboo = await f.catalog.bamboo();
  const order = await orderOf(bamboo, 2);
  const edited = [{ ...order.data.order[0], quantity: 5 }];
  const error = await assertRejected(
    f.updateOrder(order, { order: edited }),
    "INVALID_ORDER"
  );
  assert.match(error.message, /Cancel the order and create a new one/);
  await assertRejected(
    f.updateOrder(order, { order: edited, orderStatus: CANCELLED }),
    "INVALID_ORDER"
  );
  await assertRejected(f.updateOrder(order, { order: [] }), "INVALID_ORDER");
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.deepEqual(await f.stock(bamboo), [3, 3, 3, 3]);
});

test("saving an order with unchanged items is accepted whatever the representation", async () => {
  const bamboo = await f.catalog.bamboo();
  const order = await orderOf(bamboo, 2);
  const items = order.data.order;
  await f.updateOrder(order, { order: items, name: "Renamed" });
  await f.updateOrder(order, { order: JSON.parse(JSON.stringify(items)) });
  await f.updateOrder(order, { order: JSON.stringify(items) });
  assert.deepEqual(await f.stock(bamboo), [3, 3, 3, 3]);
  assert.deepEqual(await f.storedItems(order), items);
  await f.updateOrder(order, { orderStatus: CANCELLED });
  assert.deepEqual(await f.stock(bamboo), [5, 5, 5, 5]);
});

test("a stringified edit of a cancelled order is stored as a list and restores its stock", async () => {
  const bamboo = await f.catalog.bamboo();
  const order = await orderOf(bamboo, 2);
  await f.updateOrder(order, { orderStatus: CANCELLED });
  const edited = [{ ...order.data.order[0], quantity: 1 }];
  await f.updateOrder(order, { order: JSON.stringify(edited) });
  assert.deepEqual(await f.storedItems(order), edited);
  await f.updateOrder(order, { orderStatus: PROCESSING });
  assert.deepEqual(await f.stock(bamboo), [4, 4, 4, 4]);
  await f.updateOrder(order, { orderStatus: CANCELLED });
  assert.deepEqual(await f.stock(bamboo), [5, 5, 5, 5]);
});

test("item edits of a cancelled order are written under the lock and removed from the outgoing data", async () => {
  const bamboo = await f.catalog.bamboo();
  const order = await orderOf(bamboo, 2);
  await f.updateOrder(order, { orderStatus: CANCELLED });
  const edited = [{ ...order.data.order[0], quantity: 1 }];
  const outgoing = { order: edited, name: "Renamed" };
  await lifecycles.beforeUpdate({
    params: { where: { id: order.id }, data: outgoing },
  });
  assert.equal("order" in outgoing, false);
  assert.equal(outgoing.name, "Renamed");
  assert.deepEqual(await f.storedItems(order), edited);
});

test("an item edit racing a restore never leaves stock out of step with the stored items", async () => {
  const bamboo = await f.catalog.bamboo();
  for (let round = 0; round < 8; round += 1) {
    await f.setStock(bamboo, 5);
    const order = await orderOf(bamboo, 2);
    await f.updateOrder(order, { orderStatus: CANCELLED });
    const [edit, restore] = await Promise.allSettled([
      f.updateOrder(order, {
        order: [{ ...order.data.order[0], quantity: 1 }],
      }),
      f.updateOrder(order, { orderStatus: PROCESSING }),
    ]);
    assert.equal(restore.status, "fulfilled", restore.reason?.message);
    if (edit.status === "rejected") {
      assert.equal(edit.reason.details?.code, "INVALID_ORDER");
    }
    const [{ quantity }] = await f.storedItems(order);
    assert.equal(quantity, edit.status === "fulfilled" ? 1 : 2);
    assert.equal(await f.statusOf(order), PROCESSING);
    assert.equal(await f.isReserved(order), true);
    const left = 5 - quantity;
    assert.deepEqual(await f.stock(bamboo), [left, left, left, left]);
    await f.updateOrder(order, { orderStatus: CANCELLED });
    assert.deepEqual(await f.stock(bamboo), [5, 5, 5, 5]);
  }
});

test("a cancelled order with empty or broken items cannot be restored", async () => {
  const bamboo = await f.catalog.bamboo();
  const order = await orderOf(bamboo, 2);
  await f.updateOrder(order, { orderStatus: CANCELLED });
  const [line] = order.data.order;
  for (const items of [
    [],
    [{ quantity: 1 }],
    [{ compositeId: bamboo.compositeId, quantity: 0 }],
    [line, { odId: null, quantity: 1 }],
  ]) {
    await f.updateOrder(order, { order: items });
    const error = await assertRejected(
      f.updateOrder(order, { orderStatus: PROCESSING }),
      "INVALID_ORDER"
    );
    assert.match(error.message, /items are empty or invalid/);
    assert.equal(await f.statusOf(order), CANCELLED);
    assert.equal(await f.isReserved(order), false);
    assert.deepEqual(await f.stock(bamboo), [5, 5, 5, 5]);
  }
  await f.updateOrder(order, { order: [line] });
  await f.updateOrder(order, { orderStatus: PROCESSING });
  assert.deepEqual(await f.stock(bamboo), [3, 3, 3, 3]);
});

test("an item edit of a cancelled order that is not a list is rejected", async () => {
  const bamboo = await f.catalog.bamboo();
  const order = await orderOf(bamboo, 2);
  await f.updateOrder(order, { orderStatus: CANCELLED });
  for (const items of ["not json", { compositeId: bamboo.compositeId }, null]) {
    await assertRejected(
      f.updateOrder(order, { order: items }),
      "INVALID_ORDER"
    );
  }
  assert.deepEqual(await f.storedItems(order), order.data.order);
});

test("the items of a cancelled order can be edited while it stays cancelled", async () => {
  const bamboo = await f.catalog.bamboo();
  const order = await orderOf(bamboo, 2);
  await f.updateOrder(order, { orderStatus: CANCELLED });
  const edited = [{ ...order.data.order[0], quantity: 1 }];
  await f.updateOrder(order, { order: edited, orderStatus: CANCELLED });
  await f.updateOrder(order, { order: edited });
  assert.deepEqual(await f.stock(bamboo), [5, 5, 5, 5]);
  await assertRejected(
    f.updateOrder(order, {
      order: [{ ...edited[0], quantity: 3 }],
      orderStatus: DONE,
    }),
    "INVALID_ORDER"
  );
  assert.equal(await f.statusOf(order), CANCELLED);
});

test("cancelling after a product's compositeId changed returns its stock by odId", async () => {
  const bamboo = await f.catalog.bamboo();
  const order = await orderOf(bamboo, 2);
  const renamed = `${bamboo.compositeId}-renamed`;
  await f
    .products()
    .where("composite_id", bamboo.compositeId)
    .update({ composite_id: renamed });
  const logs = captureErrorLogs(strapi);
  try {
    await f.updateOrder(order, { orderStatus: CANCELLED });
  } finally {
    logs.restore();
  }
  assert.deepEqual(await f.stock(renamed), [5, 5, 5, 5]);
  assert.equal(await f.isReserved(order), false);
  assert.deepEqual(logs.logged, []);
  await f.updateOrder(order, { orderStatus: PROCESSING });
  assert.deepEqual(await f.stock(renamed), [3, 3, 3, 3]);
  assert.equal(await f.isReserved(order), true);
});

test("cancelling an order whose product is gone is accepted and logged", async () => {
  const coal = await f.catalog.coal();
  const bamboo = await f.catalog.bamboo();
  const order = await f.createOrder([
    { compositeId: coal.compositeId, quantity: 1 },
    { compositeId: bamboo.compositeId, quantity: 1 },
  ]);
  await f.products().where("document_id", coal.documentId).delete();
  const logs = captureErrorLogs(strapi);
  try {
    await f.updateOrder(order, { orderStatus: CANCELLED });
  } finally {
    logs.restore();
  }
  assert.equal(await f.statusOf(order), CANCELLED);
  assert.equal(await f.isReserved(order), false);
  assert.deepEqual(await f.stock(bamboo), [5, 5, 5, 5]);
  assert.equal(logs.logged.length, 1);
  assert.match(
    logs.logged[0][0],
    new RegExp(`Order ${order.id} was cancelled, but no product matches.*Coal`)
  );
});

test("an odId reused by another product moves no stock on cancel or restore", async () => {
  const coal = await f.catalog.coal();
  const bamboo = await f.catalog.bamboo();
  const order = await f.createOrder([
    { compositeId: coal.compositeId, quantity: 1 },
    { compositeId: bamboo.compositeId, quantity: 1 },
  ]);
  await f.products().where("document_id", coal.documentId).delete();
  const mint = await f.createProduct({
    name: "Mint",
    ruName: "Мята",
    stock: 5,
  });
  await f
    .products()
    .where("document_id", mint.documentId)
    .update({ od_id: coal.odId });
  const logs = captureErrorLogs(strapi);
  try {
    await f.updateOrder(order, { orderStatus: CANCELLED });
  } finally {
    logs.restore();
  }
  assert.equal(await f.statusOf(order), CANCELLED);
  assert.equal(await f.isReserved(order), false);
  assert.deepEqual(await f.stock(mint), [5, 5, 5, 5]);
  assert.deepEqual(await f.stock(bamboo), [5, 5, 5, 5]);
  assert.equal(logs.logged.length, 1);
  assert.match(
    logs.logged[0][0],
    new RegExp(`Order ${order.id} was cancelled, but no product matches.*Coal`)
  );
  const error = await assertRejected(
    f.updateOrder(order, { orderStatus: PROCESSING }),
    "INVALID_ORDER"
  );
  assert.match(
    error.message,
    new RegExp(`odId ${coal.odId} now belongs to a product not named "Coal"`)
  );
  assert.match(error.message, /Set the compositeId/);
  assert.equal(await f.statusOf(order), CANCELLED);
  assert.deepEqual(await f.stock(mint), [5, 5, 5, 5]);
  assert.deepEqual(await f.stock(bamboo), [5, 5, 5, 5]);
});

test("restoring a confirmed promo order never suggests editing a frozen product id", async () => {
  const { order, cost, fallback } = await f.createCostOrder();
  await f.updateOrder(order, { orderStatus: CANCELLED });
  const original = await f.storedItems(order);
  const replacement = await f.catalog.ukOnly(5);
  await f.products().where("document_id", cost.documentId).delete();
  await f.products().where("document_id", replacement.documentId).update({ od_id: cost.odId });

  const checkRestore = async (reason) => {
    const error = await assertRejected(f.updateOrder(order, { orderStatus: PROCESSING }), "INVALID_ORDER");
    assert.match(error.message, reason);
    assert.match(error.message, /confirmed promo items cannot be edited/i);
    assert.doesNotMatch(error.message, /Set the compositeId/);
    assert.equal(await f.statusOf(order), CANCELLED);
    assert.equal(await f.isReserved(order), false);
    assert.deepEqual(await f.stock(replacement), [5, 5]);
    assert.deepEqual(await f.stock(fallback), [2, 2]);
  };
  await checkRestore(/now belongs to a product not named/);
  const twin = await f.catalog.bamboo();
  await f.products().where("document_id", twin.documentId).update({ od_id: cost.odId });
  await checkRestore(/matches several products/);
  assert.deepEqual(await f.stock(twin), [5, 5, 5, 5]);
  const edited = original.map((line) => line.compositeId === cost.compositeId
    ? { ...line, compositeId: replacement.compositeId }
    : line);
  await assertRejected(f.updateOrder(order, { order: edited }), "INVALID_ORDER");
  assert.deepEqual(await f.storedItems(order), original);

  await f.orders().where("id", order.id).update({ order: JSON.stringify([]) });
  await checkRestore(/items are empty or invalid/);
});

test("a legacy line whose odId matches several products moves no stock", async () => {
  const bamboo = await f.catalog.bamboo();
  const twin = await f.catalog.ukOnly(5);
  await f
    .products()
    .where("document_id", twin.documentId)
    .update({ od_id: bamboo.odId });
  const line = [{ id: 1, odId: bamboo.odId, quantity: 1 }];
  const cancelled = await f.insertOrder({
    status: CANCELLED,
    stock_reserved: false,
    order: line,
  });
  const active = await f.insertOrder({
    status: PROCESSING,
    stock_reserved: true,
    order: line,
  });
  const error = await assertRejected(
    f.updateOrder(cancelled, { orderStatus: PROCESSING }),
    "INVALID_ORDER"
  );
  assert.match(
    error.message,
    new RegExp(`odId ${bamboo.odId} matches several products`)
  );
  assert.equal(await f.statusOf(cancelled), CANCELLED);
  assert.equal(await f.isReserved(cancelled), false);
  const logs = captureErrorLogs(strapi);
  try {
    await f.updateOrder(active, { orderStatus: CANCELLED });
  } finally {
    logs.restore();
  }
  assert.equal(await f.isReserved(active), false);
  assert.match(
    logs.logged[0][0],
    new RegExp(`Order ${active.id} was cancelled, but no product`)
  );
  assert.deepEqual(await f.stock(bamboo), [5, 5, 5, 5]);
  assert.deepEqual(await f.stock(twin), [5, 5]);
});

test("a cancelled legacy order with odId-only items can be restored by its ru name", async () => {
  const bamboo = await f.catalog.bamboo();
  const order = await f.insertOrder({
    status: CANCELLED,
    stock_reserved: false,
    order: [{ id: 2, odId: bamboo.odId, name: "Бамбук", quantity: 2 }],
  });
  await f.updateOrder(order, { orderStatus: PROCESSING });
  assert.deepEqual(await f.stock(bamboo), [3, 3, 3, 3]);
  assert.equal(await f.isReserved(order), true);
});

test("a status change with a value the order columns cannot hold moves no stock", async () => {
  const bamboo = await f.catalog.bamboo();
  const order = await orderOf(bamboo, 2);
  await assert.rejects(
    f.updateOrder(order, { orderStatus: CANCELLED, name: "x".repeat(256) }),
    { name: "ValidationError" }
  );
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.deepEqual(await f.stock(bamboo), [3, 3, 3, 3]);
  const query = strapi.db.query(ORDER_UID);
  const nameError = await assertRejected(
    query.update({
      where: { id: order.id },
      data: { orderStatus: CANCELLED, name: "x".repeat(256) },
    }),
    "INVALID_ORDER"
  );
  assert.match(nameError.message, /"name" is too long/);
  const promocodeError = await assertRejected(
    query.update({
      where: { id: order.id },
      data: { orderStatus: CANCELLED, promocode: "p".repeat(256) },
    }),
    "INVALID_ORDER"
  );
  assert.match(promocodeError.message, /"promocode" is too long/);
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.deepEqual(await f.stock(bamboo), [3, 3, 3, 3]);
  await query.update({
    where: { id: order.id },
    data: { orderStatus: CANCELLED, name: "😀".repeat(255) },
  });
  assert.equal(await f.statusOf(order), CANCELLED);
  assert.deepEqual(await f.stock(bamboo), [5, 5, 5, 5]);
});

test("an explicit empty status is rejected and an omitted one is still accepted", async () => {
  const bamboo = await f.catalog.bamboo();
  const coal = await f.catalog.coal();
  const order = await orderOf(bamboo, 2);
  await assertRejected(
    f.updateOrder(order, { orderStatus: null }),
    "INVALID_ORDER"
  );
  assert.equal(await f.statusOf(order), PROCESSING);
  await f.updateOrder(order, { orderStatus: CANCELLED });
  for (const extra of [
    {},
    { order: [{ ...order.data.order[0], quantity: 1 }] },
  ]) {
    await assertRejected(
      f.updateOrder(order, { orderStatus: null, ...extra }),
      "INVALID_ORDER"
    );
    assert.equal(await f.statusOf(order), CANCELLED);
    assert.deepEqual(await f.storedItems(order), order.data.order);
  }
  await f.updateOrder(order, { name: "Renamed" });
  assert.equal((await f.orderRow(order)).name, "Renamed");
  const legacy = await f.insertOrder({
    status: null,
    order: [{ compositeId: coal.compositeId, quantity: 1 }],
  });
  await f.updateOrder(legacy, { orderStatus: null, name: "Legacy" });
  assert.equal((await f.orderRow(legacy)).name, "Legacy");
  assert.deepEqual(await f.stock(bamboo), [5, 5, 5, 5]);
  assert.deepEqual(await f.stock(coal), [2, 2, 2, 2]);
});

test("an order created as cancelled is not reserved and completing it reserves it", async () => {
  const coal = await f.catalog.coal();
  const order = await orderOf(coal, 1, { orderStatus: CANCELLED });
  assert.equal(await f.isReserved(order), false);
  await f.updateOrder(order, { orderStatus: DONE });
  assert.equal(await f.isReserved(order), true);
  assert.deepEqual(await f.stock(coal), [1, 1, 1, 1]);
});

test("the reserved flag cannot be written by clients and follows cancel and restore", async () => {
  const coal = await f.catalog.coal();
  const order = await orderOf(coal, 1);
  await f.updateOrder(order, { stockReserved: false });
  assert.equal(await f.isReserved(order), true);
  await f.updateOrder(order, { orderStatus: CANCELLED, stockReserved: true });
  assert.equal(await f.isReserved(order), false);
  assert.deepEqual(await f.stock(coal), [2, 2, 2, 2]);
  await f.updateOrder(order, { orderStatus: PROCESSING, stockReserved: false });
  assert.equal(await f.isReserved(order), true);
  assert.deepEqual(await f.stock(coal), [1, 1, 1, 1]);
});

test("original items cannot be written by clients", async () => {
  const coal = await f.catalog.coal();
  const original = [{ compositeId: coal.compositeId, quantity: 1 }];
  const order = await f.insertOrder({
    status: PROCESSING,
    stock_reserved: true,
    order: original,
    original_items: JSON.stringify(original),
  });
  await f.updateOrder(order, { originalItems: [], name: "Renamed" });
  const row = await f.orderRow(order);
  const stored =
    typeof row.original_items === "string"
      ? JSON.parse(row.original_items)
      : row.original_items;
  assert.deepEqual(stored, original);
  assert.equal(row.name, "Renamed");
});

test("cancelling an order that never reserved stock does not restock it", async () => {
  const coal = await f.catalog.coal();
  const order = await f.insertOrder({
    status: PROCESSING,
    stock_reserved: false,
    order: [{ compositeId: coal.compositeId, quantity: 1 }],
  });
  await f.updateOrder(order, { orderStatus: CANCELLED });
  assert.deepEqual(await f.stock(coal), [2, 2, 2, 2]);
  assert.equal(await f.isReserved(order), false);
});

test("orders stored before the reserved flag existed follow their status", async () => {
  const coal = await f.catalog.coal();
  const items = [{ compositeId: coal.compositeId, quantity: 1 }];
  const active = await f.insertOrder({ status: PROCESSING, order: items });
  const cancelled = await f.insertOrder({ status: CANCELLED, order: items });
  await f.updateOrder(active, { orderStatus: CANCELLED });
  assert.deepEqual(await f.stock(coal), [3, 3, 3, 3]);
  await f.updateOrder(cancelled, { orderStatus: PROCESSING });
  assert.deepEqual(await f.stock(coal), [2, 2, 2, 2]);
  assert.equal(await f.isReserved(active), false);
  assert.equal(await f.isReserved(cancelled), true);
});

test("an admin restore is not limited by the reservation time", async () => {
  const coal = await f.catalog.coal();
  const order = await orderOf(coal, 1);
  await f.updateOrder(order, { orderStatus: CANCELLED });
  const original = RESERVATION_CLOCK.now;
  let calls = 0;
  const startedAt = Date.now();
  RESERVATION_CLOCK.now = () =>
    startedAt + (calls++ === 0 ? 0 : 30 * 24 * 3600 * 1000);
  try {
    await f.updateOrder(order, { orderStatus: PROCESSING });
  } finally {
    RESERVATION_CLOCK.now = original;
  }
  assert.equal(await f.isReserved(order), true);
  assert.deepEqual(await f.stock(coal), [1, 1, 1, 1]);
});

test("nothing depends on the order's publishedAt, which Strapi rewrites on every save", async () => {
  const coal = await f.catalog.coal();
  const order = await orderOf(coal, 1);
  const created = await f.orderRow(order);
  await f.orders().where("id", order.id).update({ published_at: null });
  await f.updateOrder(order, { orderStatus: CANCELLED });
  const cancelled = await f.orderRow(order);
  assert.notEqual(cancelled.published_at, null);
  assert.equal(
    new Date(cancelled.created_at).getTime(),
    new Date(created.created_at).getTime()
  );
  assert.deepEqual(await f.stock(coal), [2, 2, 2, 2]);
  await f.updateOrder(order, { orderStatus: PROCESSING });
  assert.deepEqual(await f.stock(coal), [1, 1, 1, 1]);
});

const cancelReasonOf = async (order) => (await f.orderRow(order)).cancel_reason;

test("an admin cancel with a reason returns stock like any cancel and keeps the reason", async () => {
  const bamboo = await f.catalog.bamboo();
  const order = await orderOf(bamboo, 2);
  await f.updateOrder(order, { orderStatus: CANCELLED, cancelReason: "supplier_out" });
  assert.equal(await f.statusOf(order), CANCELLED);
  assert.equal(await cancelReasonOf(order), "supplier_out");
  assert.deepEqual(await f.stock(bamboo), [5, 5, 5, 5]);
  assert.equal(await f.isReserved(order), false);

  await f.updateOrder(order, { orderStatus: CANCELLED, address: "Kyiv" });
  assert.equal(await cancelReasonOf(order), "supplier_out");
  await f.updateOrder(order, { address: "Lviv" });
  assert.equal(await cancelReasonOf(order), "supplier_out");
});

test("a matching internal stamp allows a narrow reason correction without changing the cancellation", async () => {
  const product = await f.catalog.bamboo();
  const order = await orderOf(product, 1);
  await f.updateOrder(order, { orderStatus: CANCELLED, cancelReason: "client_refused" });
  const before = await f.orderRow(order);
  const stamp = new Date(before.status_changed_at).toISOString();
  await f.updateOrder(order, { orderStatus: CANCELLED, statusChangedAt: stamp, cancelReason: "supplier_out" });
  const after = await f.orderRow(order);
  assert.equal(after.cancel_reason, "supplier_out");
  for (const field of ["status", "status_changed_at", "status_changed_by", "status_comment_id", "stock_reserved"]) {
    assert.deepEqual(after[field], before[field], field);
  }
  assert.deepEqual(await f.stock(product), [5, 5, 5, 5]);
  await assert.rejects(f.updateOrder(order, {
    orderStatus: CANCELLED, statusChangedAt: null, cancelReason: "client_refused",
  }), /reload/i);
  assert.deepEqual(await f.orderRow(order), after);
});

test("a matching stamp on a form echo or forged metadata cannot overwrite a newer reason", async () => {
  const product = await f.catalog.bamboo();
  const order = await orderOf(product, 1);
  await f.updateOrder(order, { orderStatus: CANCELLED, cancelReason: "client_refused" });
  const before = await f.orderRow(order);
  const echo = { orderStatus: CANCELLED, statusChangedAt: before.status_changed_at, cancelReason: "client_refused" };
  await f.updateOrder(order, { cancelReason: "supplier_out" });
  await f.updateOrder(order, { ...echo, name: "Renamed" });
  assert.equal((await f.orderRow(order)).name, "Renamed");
  assert.equal(await cancelReasonOf(order), "supplier_out");
  await f.updateOrder(order, { name: "Another name", statusChangedAt: echo.statusChangedAt, cancelReason: echo.cancelReason });
  assert.equal((await f.orderRow(order)).name, "Another name");
  assert.equal(await cancelReasonOf(order), "supplier_out");
  await f.updateOrder(order, {
    ...echo, statusChangedBy: "Fake", statusCommentId: 42, stockReserved: true, paid: true, deliveryLoss: 180,
    deliveryLossChangedAt: "2026-01-01T00:00:00.000Z", deliveryLossMessageId: 42,
  });
  const after = await f.orderRow(order);
  assert.equal(after.cancel_reason, "supplier_out");
  for (const field of [
    "status_changed_at", "status_changed_by", "status_comment_id", "stock_reserved", "paid", "delivery_loss",
    "delivery_loss_changed_at", "delivery_loss_message_id",
  ]) {
    assert.deepEqual(after[field], before[field], field);
  }
  assert.deepEqual(await f.stock(product), [5, 5, 5, 5]);
});

test("leaving the cancelled status clears the cancel reason", async () => {
  const bamboo = await f.catalog.bamboo();
  const order = await orderOf(bamboo, 2);
  await f.updateOrder(order, { orderStatus: CANCELLED, cancelReason: "client_refused" });
  await f.updateOrder(order, { orderStatus: PROCESSING, cancelReason: "client_refused" });
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.equal(await cancelReasonOf(order), null);
  assert.deepEqual(await f.stock(bamboo), [3, 3, 3, 3]);

  await f.updateOrder(order, { orderStatus: SHIPPED, cancelReason: "supplier_out" });
  assert.equal(await cancelReasonOf(order), null);
});

for (const stamp of [null, "2025-01-02T03:04:00.000Z", "2099-03-03T12:00:00.000Z"]) {
  test(`admin stamp ${stamp} cannot restore a cancelled order`, async () => {
    const bamboo = await f.catalog.bamboo();
    const order = await orderOf(bamboo, 1);
    await f.updateOrder(order, { orderStatus: CANCELLED, cancelReason: "client_refused" });
    const before = await f.orderRow(order);
    await assert.rejects(f.updateOrder(order, {
      orderStatus: PROCESSING, statusChangedAt: stamp, statusChangedBy: "Staff", statusCommentId: 42,
      name: "Stale", cancelReason: null,
    }), /reload/i);
    assert.deepEqual(await f.orderRow(order), before);
    assert.deepEqual(await f.stock(bamboo), [5, 5, 5, 5]);
  });
}

test("admin stamp metadata alone cannot replace the author, reason or version on a name patch", async () => {
  const bamboo = await f.catalog.bamboo();
  const order = await orderOf(bamboo, 1);
  await f.updateOrder(order, { orderStatus: CANCELLED, cancelReason: "supplier_out" });
  const before = await f.orderRow(order);
  await f.updateOrder(order, { name: "Renamed", statusChangedAt: null, statusChangedBy: "Staff",
    statusCommentId: 12, cancelReason: null });
  const after = await f.orderRow(order);
  assert.equal(after.name, "Renamed");
  for (const field of ["status", "status_changed_at", "status_changed_by", "status_comment_id", "cancel_reason", "stock_reserved"]) {
    assert.deepEqual(after[field], before[field], field);
  }
  assert.deepEqual(await f.stock(bamboo), [5, 5, 5, 5]);
  await f.updateOrder(order, { orderStatus: PROCESSING, statusChangedAt: before.status_changed_at });
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.equal(await f.isReserved(order), true);
  assert.deepEqual(await f.stock(bamboo), [4, 4, 4, 4]);
});

test("admin stamp is compared after waiting for a concurrent status writer", async () => {
  const bamboo = await f.catalog.bamboo();
  const order = await orderOf(bamboo, 1);
  const first = { orderStatus: CANCELLED, statusChangedAt: null };
  const second = { orderStatus: SHIPPED, statusChangedAt: null };
  const results = await Promise.allSettled([f.updateOrder(order, first), f.updateOrder(order, second)]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.match(results.find((r) => r.status === "rejected").reason.message, /reload/i);
  const reserved = await f.statusOf(order) === SHIPPED;
  assert.equal(await f.isReserved(order), reserved);
  assert.deepEqual(await f.stock(bamboo), Array(4).fill(reserved ? 4 : 5));
});
