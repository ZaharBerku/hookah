import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";
import {
  CANCELLED,
  PROCESSING,
  assertRejected,
  captureErrorLogs,
  createOrderFixtures,
} from "./order-fixtures.mjs";
import { startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const {
  changeOrderItems,
  consumeOrderStock,
  loadOrderView,
  orderAmounts,
} = require("../src/api/order/utils/order-item-changes.js");
const { REASON } = require("../src/order-telegram/texts.js");
const { ORDER_CHANGE_UID } = require("../src/order-telegram/content-types.js");

const HOLD_MS = 7 * 24 * 60 * 60 * 1000;

let app;
let strapi;
let f;
let messageId = 1000;

before(async () => {
  app = await startStrapi({ name: "order_item_changes" });
  strapi = app.strapi;
  f = createOrderFixtures(strapi);
});
after(() => app?.stop());

const author = (at = new Date("2026-12-15T08:20:00.000Z")) => ({
  authorName: "Nazar",
  authorId: 42,
  commentMessageId: ++messageId,
  at,
});

const remove = (order, reason, lines, by = author()) =>
  changeOrderItems(strapi, order.id, { kind: "remove", reason, lines }, by);

const restore = (order, lines, by = author()) =>
  changeOrderItems(
    strapi,
    order.id,
    { kind: "restore", reason: null, lines },
    by
  );

const line = (position, quantity = null) => ({ position, quantity });

let productSequence = 0;
const setup = async ({ quantities = [1, 3, 2], stock = 5 } = {}) => {
  const created = [];
  for (const index of quantities.keys()) {
    productSequence += 1;
    created.push(await f.createProduct({
      name: `Item ${productSequence}`,
      ruName: `Товар ${productSequence}`,
      price: 100 + index * 10,
      stock,
    }));
  }
  const products = created
    .sort((a, b) => (a.compositeId < b.compositeId ? -1 : 1))
    .map((product, index) => ({ ...product, ordered: quantities[index] }));
  const order = await f.createOrder(
    products.map((product) => ({
      compositeId: product.compositeId,
      quantity: product.ordered,
    }))
  );
  const items = await f.storedItems(order);
  assert.deepEqual(items.map((item) => item.quantity), quantities);
  const byPosition = items.map((item) =>
    products.find((product) => product.compositeId === item.compositeId)
  );
  return { order, items, at: (position) => byPosition[position - 1] };
};

const productRows = (product) =>
  f
    .products()
    .where("document_id", product.documentId)
    .orderBy("id")
    .select("number_of", "stock_base", "restock_held_until");

const changesOf = (order) =>
  strapi.db.query(ORDER_CHANGE_UID).findMany({
    where: { order: { id: order.id } },
    orderBy: { id: "asc" },
  });

const snapshot = async (order, products) => ({
  row: await f.orderRow(order),
  stock: await Promise.all(products.map((product) => productRows(product))),
  changes: (await changesOf(order)).length,
});

test("removing a whole position for a client refusal returns its stock", async () => {
  const { order, items, at } = await setup();
  const target = at(2);
  const result = await remove(order, REASON.clientRefused, [line(2)]);
  assert.equal(result.outcome, "changed");
  assert.deepEqual(result.applied, [
    {
      position: 2,
      name: items[1].name,
      quantity: target.ordered,
      left: 0,
      stockEffect: "returned",
      stockBefore: null,
    },
  ]);
  const stored = await f.storedItems(order);
  assert.deepEqual(
    stored.map((item) => item.position),
    [1, 3]
  );
  assert.ok(!stored.some((item) => item.compositeId === target.compositeId));
  assert.deepEqual(await f.stock(target), [5, 5, 5, 5]);
  const { original_items: original } = await f.orderRow(order);
  assert.deepEqual(JSON.parse(original), items);
  const changes = await changesOf(order);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].action, "removed");
  assert.equal(changes[0].reason, REASON.clientRefused);
  assert.equal(changes[0].stockEffect, "returned");
  assert.equal(changes[0].position, 2);
  assert.equal(changes[0].quantity, target.ordered);
  assert.match(
    changes[0].summary,
    new RegExp(
      `^\\d\\d\\.\\d\\d \\d\\d:\\d\\d Nazar: ➖ 2\\. ${items[1].name} × 3$`
    )
  );
  assert.deepEqual(result.totals, {
    amount: stored.reduce(
      (sum, item) => sum + Math.floor(item.price * item.quantity),
      0
    ),
    amountWithDiscount: stored.reduce(
      (sum, item) => sum + Math.floor(item.price * item.quantity),
      0
    ),
  });
});

test("a supplier shortage of one unit zeroes the product and holds the restock", async () => {
  const { order, at } = await setup();
  const target = at(2);
  const when = new Date("2026-12-15T10:00:00.000Z");
  const result = await remove(
    order,
    REASON.supplierOut,
    [line(2, 1)],
    author(when)
  );
  assert.equal(result.outcome, "changed");
  assert.equal(result.applied[0].left, 2);
  assert.equal(result.applied[0].stockEffect, "consumed");
  assert.equal(result.applied[0].stockBefore, 2);
  const stored = await f.storedItems(order);
  assert.equal(stored.find((item) => item.position === 2).quantity, 2);
  const rows = await productRows(target);
  assert.equal(rows.length, 4);
  for (const row of rows) {
    assert.equal(Number(row.number_of), 0);
    assert.equal(Number(row.stock_base), 0);
    assert.equal(
      new Date(row.restock_held_until).getTime(),
      when.getTime() + HOLD_MS
    );
  }
  const [change] = await changesOf(order);
  assert.equal(change.stockEffect, "consumed");
  assert.equal(change.reason, REASON.supplierOut);
  assert.equal(change.stockBefore, 2);
  assert.equal(change.quantity, 1);
  assert.match(change.summary, / 🚫 2\. .+ × 1$/);
});

test("a zeroing records the lowest stock the product had and a return records none", async () => {
  const { order, at } = await setup();
  const [first] = await f
    .products()
    .where("document_id", at(2).documentId)
    .orderBy("id")
    .select("id");
  await f.products().where("id", first.id).update({ number_of: 1 });
  const zeroed = await remove(order, REASON.supplierOut, [line(2, 1)]);
  assert.equal(zeroed.applied[0].stockBefore, 1);
  const returned = await remove(order, REASON.clientRefused, [line(3)]);
  assert.equal(returned.applied[0].stockBefore, null);
  assert.deepEqual(
    (await changesOf(order)).map((change) => [change.position, change.stockBefore]),
    [
      [2, 1],
      [3, null],
    ]
  );
});

test("restoring a refused position reserves it again in its original place", async () => {
  const { order, items, at } = await setup();
  await remove(order, REASON.clientRefused, [line(2)]);
  assert.deepEqual(await f.stock(at(2)), [5, 5, 5, 5]);
  const result = await restore(order, [line(2)]);
  assert.equal(result.outcome, "changed");
  assert.deepEqual(result.applied, [
    {
      position: 2,
      name: items[1].name,
      quantity: 3,
      left: 3,
      stockEffect: "reserved",
      stockBefore: null,
    },
  ]);
  assert.deepEqual(await f.stock(at(2)), [2, 2, 2, 2]);
  const stored = await f.storedItems(order);
  assert.deepEqual(
    stored,
    items.map((item, index) => ({ ...item, position: index + 1 }))
  );
  const changes = await changesOf(order);
  assert.equal(changes[1].action, "restored");
  assert.equal(changes[1].stockEffect, "reserved");
  assert.match(changes[1].summary, / ➕ 2\. .+ × 3$/);
});

test("restoring a supplier shortage brings the line back without stock or clearing the hold", async () => {
  const { order, at } = await setup();
  const when = new Date("2026-12-15T09:00:00.000Z");
  await remove(order, REASON.supplierOut, [line(1)], author(when));
  const result = await restore(order, [line(1)]);
  assert.equal(result.outcome, "changed");
  assert.equal(result.applied[0].stockEffect, "none");
  const [, restored] = await changesOf(order);
  assert.equal(restored.action, "restored");
  assert.equal(restored.reason, REASON.supplierOut);
  assert.equal(restored.stockEffect, "none");
  assert.equal(restored.quantity, 1);
  const stored = await f.storedItems(order);
  assert.deepEqual(
    stored.map((item) => [item.position, item.quantity]),
    [
      [1, 1],
      [2, 3],
      [3, 2],
    ]
  );
  for (const row of await productRows(at(1))) {
    assert.equal(Number(row.number_of), 0);
    assert.equal(Number(row.stock_base), 0);
    assert.equal(
      new Date(row.restock_held_until).getTime(),
      when.getTime() + HOLD_MS
    );
  }
});

test("a restore without enough stock fails and changes nothing", async () => {
  const { order, at } = await setup();
  await remove(order, REASON.clientRefused, [line(1), line(2)]);
  await f.setStock(at(2), 0);
  const products = [at(1), at(2), at(3)];
  const before = await snapshot(order, products);
  await assertRejected(restore(order, [line(1), line(2)]), "OUT_OF_STOCK");
  assert.deepEqual(await snapshot(order, products), before);
});

test("a restore undoes the most recent removal of the position first", async () => {
  const { order, at } = await setup();
  const target = at(2);
  await remove(order, REASON.clientRefused, [line(2, 1)]);
  assert.deepEqual(await f.stock(target), [3, 3, 3, 3]);
  await remove(order, REASON.supplierOut, [line(2, 1)]);
  await f.setStock(target, 10);
  const first = await restore(order, [line(2, 1)]);
  assert.equal(first.applied[0].stockEffect, "none");
  assert.equal(first.applied[0].left, 2);
  assert.deepEqual(await f.stock(target), [10, 10, 10, 10]);
  const second = await restore(order, [line(2, 1)]);
  assert.equal(second.applied[0].stockEffect, "reserved");
  assert.deepEqual(await f.stock(target), [9, 9, 9, 9]);
  const changes = await changesOf(order);
  assert.deepEqual(
    changes.map((change) => [change.action, change.reason, change.stockEffect]),
    [
      ["removed", REASON.clientRefused, "returned"],
      ["removed", REASON.supplierOut, "consumed"],
      ["restored", REASON.supplierOut, "none"],
      ["restored", REASON.clientRefused, "reserved"],
    ]
  );
});

test("a restore over units with different stock effects writes one record per effect", async () => {
  const { order, at } = await setup();
  await remove(order, REASON.clientRefused, [line(2, 1)]);
  await remove(order, REASON.supplierOut, [line(2, 1)]);
  await f.setStock(at(2), 10);
  const result = await restore(order, [line(2)]);
  assert.deepEqual(
    result.applied.map((entry) => [
      entry.position,
      entry.quantity,
      entry.left,
      entry.stockEffect,
    ]),
    [
      [2, 1, 3, "none"],
      [2, 1, 3, "reserved"],
    ]
  );
  assert.deepEqual(await f.stock(at(2)), [9, 9, 9, 9]);
});

const assertUnchanged = async (order, products, run) => {
  const before = await snapshot(order, products);
  const result = await run();
  assert.deepEqual(await snapshot(order, products), before);
  return result;
};

test("a command with an unknown position is rejected as a whole", async () => {
  const { order, at } = await setup();
  const result = await assertUnchanged(order, [at(1), at(2), at(3)], () =>
    remove(order, REASON.clientRefused, [line(2), line(9)])
  );
  assert.deepEqual(result, {
    outcome: "rejected",
    problems: [{ position: 9, code: "unknown" }],
  });
  assert.equal((await f.orderRow(order)).original_items, null);
});

test("removing a position that is already gone is rejected", async () => {
  const { order, at } = await setup();
  await remove(order, REASON.clientRefused, [line(1)]);
  const result = await assertUnchanged(order, [at(1), at(2), at(3)], () =>
    remove(order, REASON.supplierOut, [line(2, 1), line(1)])
  );
  assert.deepEqual(result, {
    outcome: "rejected",
    problems: [{ position: 1, code: "gone" }],
  });
});

test("removing more than is left is rejected", async () => {
  const { order, at } = await setup();
  const result = await assertUnchanged(order, [at(1), at(2), at(3)], () =>
    remove(order, REASON.clientRefused, [line(2, 4)])
  );
  assert.deepEqual(result, {
    outcome: "rejected",
    problems: [{ position: 2, code: "too-many" }],
  });
});

test("restoring more than was removed is rejected", async () => {
  const { order, at } = await setup();
  await remove(order, REASON.clientRefused, [line(2, 1)]);
  const result = await assertUnchanged(order, [at(1), at(2), at(3)], () =>
    restore(order, [line(2, 2)])
  );
  assert.deepEqual(result, {
    outcome: "rejected",
    problems: [{ position: 2, code: "too-many" }],
  });
});

test("restoring a position with nothing removed is rejected", async () => {
  const { order, at } = await setup();
  await remove(order, REASON.clientRefused, [line(2, 1)]);
  const result = await assertUnchanged(order, [at(1), at(2), at(3)], () =>
    restore(order, [line(2), line(1)])
  );
  assert.deepEqual(result, {
    outcome: "rejected",
    problems: [{ position: 1, code: "nothing-removed" }],
  });
});

test("a position named twice in one command is rejected", async () => {
  const { order, at } = await setup();
  const result = await assertUnchanged(order, [at(1), at(2), at(3)], () =>
    remove(order, REASON.clientRefused, [line(2, 1), line(2, 1)])
  );
  assert.deepEqual(result, {
    outcome: "rejected",
    problems: [{ position: 2, code: "duplicate" }],
  });
});

test("removing every remaining position changes nothing and reports empties", async () => {
  const { order, at } = await setup();
  await remove(order, REASON.clientRefused, [line(1)]);
  const result = await assertUnchanged(order, [at(1), at(2), at(3)], () =>
    remove(order, REASON.supplierOut, [line(2), line(3)])
  );
  assert.deepEqual(result, { outcome: "empties" });
});

test("a cancelled order is not changed", async () => {
  const { order, at } = await setup();
  await f.updateOrder(order, { orderStatus: CANCELLED });
  const result = await assertUnchanged(order, [at(1), at(2), at(3)], () =>
    remove(order, REASON.clientRefused, [line(1)])
  );
  assert.deepEqual(result, { outcome: "cancelled" });
});

test("items that no longer match the stored positions are reported as edited", async () => {
  const { order, at } = await setup();
  await remove(order, REASON.clientRefused, [line(1)]);
  const stored = await f.storedItems(order);
  stored[0].quantity = 9;
  await f
    .orders()
    .where("id", order.id)
    .update({ order: JSON.stringify(stored) });
  const result = await assertUnchanged(order, [at(1), at(2), at(3)], () =>
    remove(order, REASON.clientRefused, [line(3)])
  );
  assert.deepEqual(result, { outcome: "edited" });
});

test("the same comment applied twice moves stock once", async () => {
  const { order, at } = await setup();
  const by = author();
  const first = await remove(order, REASON.clientRefused, [line(2)], by);
  assert.equal(first.outcome, "changed");
  const second = await remove(order, REASON.clientRefused, [line(2)], by);
  assert.deepEqual(second, { outcome: "done-before" });
  assert.deepEqual(await f.stock(at(2)), [5, 5, 5, 5]);
  assert.equal((await changesOf(order)).length, 1);
});

test("cancel and restore after a partial removal move only what is left", async () => {
  const { order, at } = await setup();
  const target = at(2);
  await remove(order, REASON.clientRefused, [line(2, 1)]);
  assert.deepEqual(await f.stock(target), [3, 3, 3, 3]);
  await f.updateOrder(order, { orderStatus: CANCELLED });
  assert.deepEqual(await f.stock(target), [5, 5, 5, 5]);
  assert.deepEqual(await f.stock(at(1)), [5, 5, 5, 5]);
  await f.updateOrder(order, { orderStatus: PROCESSING });
  assert.deepEqual(await f.stock(target), [3, 3, 3, 3]);
  assert.deepEqual(await f.stock(at(1)), [4, 4, 4, 4]);
  assert.deepEqual(await f.stock(at(3)), [3, 3, 3, 3]);
});

test("a legacy line without a matching product is removed without a stock move", async () => {
  const coal = await f.createProduct({ name: "Legacy coal", stock: 4 });
  const ash = await f.createProduct({ name: "Legacy ash", stock: 4 });
  const order = await f.insertOrder({
    status: PROCESSING,
    order: [
      { id: 1, odId: 987654321, name: "Gone product", price: 50, quantity: 1 },
      {
        id: 2,
        compositeId: coal.compositeId,
        odId: coal.odId,
        name: coal.name,
        price: 100,
        quantity: 1,
      },
      { id: 3, odId: null, name: "No ids", price: 10, quantity: 2 },
    ],
  });
  const result = await remove(order, REASON.clientRefused, [line(1), line(3)]);
  assert.equal(result.outcome, "changed");
  assert.deepEqual(
    result.applied.map((entry) => [entry.position, entry.stockEffect]),
    [
      [1, "unmatched"],
      [3, "unmatched"],
    ]
  );
  assert.deepEqual(await f.stock(coal), [4, 4]);
  assert.deepEqual(await f.stock(ash), [4, 4]);
  const stored = await f.storedItems(order);
  assert.deepEqual(
    stored.map((item) => item.position),
    [2]
  );
  assert.deepEqual(
    (await changesOf(order)).map((change) => [
      change.position,
      change.stockEffect,
      change.odId,
    ]),
    [
      [1, "unmatched", 987654321],
      [3, "unmatched", null],
    ]
  );
});

const legacyOrderFixedWhileCancelled = async ({
  setCompositeId = true,
} = {}) => {
  const fixed = await f.createProduct({
    name: "Fixed bowl",
    ruName: "Виправлена чаша",
    stock: 5,
  });
  const other = await f.createProduct({ name: "Other bowl", stock: 5 });
  const order = await f.insertOrder({
    status: PROCESSING,
    order: [
      { id: 1, odId: 987654330, name: "Old bowl", price: 80, quantity: 3 },
      {
        id: 2,
        compositeId: other.compositeId,
        odId: other.odId,
        name: other.name,
        price: 90,
        quantity: 1,
      },
    ],
  });
  const partial = await remove(order, REASON.clientRefused, [line(1, 1)]);
  assert.equal(partial.applied[0].stockEffect, "unmatched");
  const logs = captureErrorLogs(strapi);
  try {
    await f.updateOrder(order, { orderStatus: CANCELLED });
  } finally {
    logs.restore();
  }
  const items = await f.storedItems(order);
  items[0] = {
    ...items[0],
    ...(setCompositeId && { compositeId: fixed.compositeId }),
    odId: fixed.odId,
    name: fixed.name,
  };
  await f.updateOrder(order, { order: items });
  await f.updateOrder(order, { orderStatus: PROCESSING });
  assert.deepEqual(await f.stock(fixed), [3, 3, 3, 3]);
  return { order, fixed };
};

test("a removal after an id fix returns the units to the product they were reserved on", async () => {
  const { order, fixed } = await legacyOrderFixedWhileCancelled();
  const result = await remove(order, REASON.clientRefused, [line(1)]);
  assert.deepEqual(
    result.applied.map((entry) => [entry.quantity, entry.stockEffect]),
    [[2, "returned"]]
  );
  assert.deepEqual(await f.stock(fixed), [5, 5, 5, 5]);
  const changes = await changesOf(order);
  assert.equal(changes.at(-1).compositeId, fixed.compositeId);
});

test("a line rebuilt after an id fix carries the fixed ids and reserves on that product", async () => {
  const { order, fixed } = await legacyOrderFixedWhileCancelled();
  await remove(order, REASON.clientRefused, [line(1)]);
  const result = await restore(order, [line(1)]);
  assert.deepEqual(
    result.applied.map((entry) => [
      entry.quantity,
      entry.left,
      entry.stockEffect,
    ]),
    [
      [2, 3, "reserved"],
      [1, 3, "none"],
    ]
  );
  assert.deepEqual(await f.stock(fixed), [3, 3, 3, 3]);
  const [rebuilt] = await f.storedItems(order);
  assert.equal(rebuilt.position, 1);
  assert.equal(rebuilt.quantity, 3);
  assert.equal(rebuilt.compositeId, fixed.compositeId);
  assert.equal(rebuilt.odId, fixed.odId);
  assert.equal(rebuilt.name, fixed.name);
  assert.equal(result.applied[0].name, fixed.name);
  const changes = await changesOf(order);
  assert.match(changes.at(-1).summary, / ➕ 1\. Fixed bowl × 1$/);
});

test("a legacy line fixed by odId and name alone is rebuilt with that name and reserves again", async () => {
  const { order, fixed } = await legacyOrderFixedWhileCancelled({
    setCompositeId: false,
  });
  const removed = await remove(order, REASON.clientRefused, [line(1)]);
  assert.equal(removed.applied[0].stockEffect, "returned");
  assert.deepEqual(await f.stock(fixed), [5, 5, 5, 5]);
  const result = await restore(order, [line(1)]);
  assert.equal(result.outcome, "changed");
  assert.equal(result.applied[0].stockEffect, "reserved");
  assert.deepEqual(await f.stock(fixed), [3, 3, 3, 3]);
  const [rebuilt] = await f.storedItems(order);
  assert.equal("compositeId" in rebuilt, false);
  assert.equal(rebuilt.odId, fixed.odId);
  assert.equal(rebuilt.name, fixed.name);
});

for (const oldCompositeId of [undefined, "999999-old-slug"]) {
  test(`correcting a ${oldCompositeId ? "stale" : "missing"} compositeId keeps the same legacy product`, async () => {
    const { order, items, at } = await setup({ quantities: [2, 1] });
    const [target, other] = items;
    const legacy = { ...target, compositeId: oldCompositeId };
    await f.orders().where("id", order.id).update({ order: JSON.stringify([legacy, other]) });
    const partial = await remove(order, REASON.clientRefused, [line(1, 1)]);
    assert.equal(partial.applied[0].stockEffect, "returned");

    await f.updateOrder(order, { orderStatus: CANCELLED });
    const [current, remaining] = await f.storedItems(order);
    await f.updateOrder(order, { order: [{ ...current, compositeId: target.compositeId }, remaining] });
    await f.updateOrder(order, { orderStatus: PROCESSING });

    const removed = await remove(order, REASON.clientRefused, [line(1)]);
    assert.equal(removed.outcome, "changed");
    assert.equal(removed.applied[0].stockEffect, "returned");
    assert.deepEqual(await f.stock(at(1)), [5, 5, 5, 5]);
    assert.equal((await restore(order, [line(1)])).outcome, "changed");
    const [rebuilt] = await f.storedItems(order);
    assert.equal(rebuilt.compositeId, target.compositeId);
    assert.equal(rebuilt.quantity, target.quantity);
    assert.deepEqual(await f.stock(at(1)), [3, 3, 3, 3]);
  });
}

test("replacing a resolvable legacy product with a different product is reported as edited", async () => {
  const { order, items, at } = await setup({ quantities: [2, 1] });
  const [target, other] = items;
  const legacy = { ...target, compositeId: undefined };
  await f.orders().where("id", order.id).update({ order: JSON.stringify([legacy, other]) });
  assert.equal((await remove(order, REASON.clientRefused, [line(1, 1)])).outcome, "changed");

  await f.updateOrder(order, { orderStatus: CANCELLED });
  const [current, remaining] = await f.storedItems(order);
  await f.updateOrder(order, { order: [{ ...current, compositeId: other.compositeId }, remaining] });
  await f.updateOrder(order, { orderStatus: PROCESSING });

  const result = await assertUnchanged(order, [at(1), at(2)], () =>
    remove(order, REASON.clientRefused, [line(1)])
  );
  assert.deepEqual(result, { outcome: "edited" });
});

test("an unknown change kind or removal reason is refused", async () => {
  const { order } = await setup();
  await assert.rejects(
    changeOrderItems(
      strapi,
      order.id,
      { kind: "swap", reason: null, lines: [line(1)] },
      author()
    ),
    TypeError
  );
  await assert.rejects(remove(order, null, [line(1)]), TypeError);
  assert.equal((await changesOf(order)).length, 0);
});

test("consuming the order stock zeroes every product, holds the restock and leaves nothing to return", async () => {
  const { order, items, at } = await setup();
  const when = new Date("2026-12-15T12:00:00.000Z");
  await strapi.db.transaction(async () => {
    const result = await consumeOrderStock(strapi, order.id, { at: when });
    assert.deepEqual(result, {
      unmatched: [],
      zeroed: items.map((item, index) => ({
        name: item.name,
        stockBefore: 5 - at(index + 1).ordered,
      })),
    });
    await f.updateOrder(order, { orderStatus: CANCELLED });
  });
  assert.equal(await f.isReserved(order), false);
  for (const position of [1, 2, 3]) {
    for (const row of await productRows(at(position))) {
      assert.equal(Number(row.number_of), 0);
      assert.equal(Number(row.stock_base), 0);
      assert.equal(
        new Date(row.restock_held_until).getTime(),
        when.getTime() + HOLD_MS
      );
    }
  }
  assert.equal(await f.statusOf(order), CANCELLED);
  assert.equal((await changesOf(order)).length, 0);
  await assertRejected(
    f.updateOrder(order, { orderStatus: PROCESSING }),
    "OUT_OF_STOCK"
  );
  assert.equal(await f.statusOf(order), CANCELLED);
});

test("consuming the stock of a cancelled order does nothing", async () => {
  const { order, at } = await setup();
  await f.updateOrder(order, { orderStatus: CANCELLED });
  const result = await consumeOrderStock(strapi, order.id, {
    at: new Date(),
  });
  assert.deepEqual(result, { unmatched: [], zeroed: [] });
  assert.deepEqual(await f.stock(at(1)), [5, 5, 5, 5]);
  assert.equal((await productRows(at(1)))[0].restock_held_until, null);
});

test("consuming the stock names the legacy lines it cannot match", async () => {
  const coal = await f.createProduct({ name: "Consumed coal", stock: 4 });
  const order = await f.insertOrder({
    status: PROCESSING,
    order: [
      { id: 1, odId: 987654322, name: "Gone product", quantity: 1 },
      { id: 2, compositeId: coal.compositeId, name: coal.name, quantity: 1 },
      { id: 3, name: "No ids", quantity: 1 },
    ],
  });
  const result = await consumeOrderStock(strapi, order.id, {
    at: new Date(),
  });
  assert.deepEqual(result, {
    unmatched: ["Gone product", "No ids"],
    zeroed: [{ name: coal.name, stockBefore: 4 }],
  });
  assert.deepEqual(await f.stock(coal), [0, 0]);
  assert.equal(await f.isReserved(order), false);
});

test("order totals follow the storefront arithmetic", async () => {
  const items = [
    {
      id: 1,
      compositeId: "a",
      name: "A",
      price: 450,
      discount: 10,
      quantity: 2,
    },
    {
      id: 2,
      compositeId: "b",
      name: "B",
      price: 199.5,
      discount: 0,
      quantity: 3,
    },
  ];
  assert.deepEqual(orderAmounts(items), {
    amount: 900 + 598,
    amountWithDiscount: 810 + 598,
  });
  const order = await f.insertOrder({ status: PROCESSING, order: items });
  const view = await loadOrderView(strapi, order.id);
  assert.equal(view.changed, false);
  assert.deepEqual(view.totals, orderAmounts(items));
  assert.deepEqual(view.originalTotals, view.totals);
  assert.deepEqual(
    view.positions.map((entry) => [
      entry.position,
      entry.originalQuantity,
      entry.quantity,
      entry.removed,
    ]),
    [
      [1, 2, 2, { client_refused: 0, supplier_out: 0 }],
      [2, 3, 3, { client_refused: 0, supplier_out: 0 }],
    ]
  );
});

test("the order view counts outstanding removals per reason", async () => {
  const { order, items } = await setup();
  await remove(order, REASON.clientRefused, [line(2, 1)]);
  await remove(order, REASON.supplierOut, [line(2, 1), line(1)]);
  await restore(order, [line(1)]);
  await remove(order, REASON.clientRefused, [line(1)]);
  const view = await loadOrderView(strapi, order.id);
  assert.equal(view.changed, true);
  assert.deepEqual(
    view.positions.map((entry) => ({ ...entry })),
    items.map((item, index) => ({
      position: index + 1,
      name: item.name,
      price: item.price,
      discount: item.discount,
      originalQuantity: item.quantity,
      quantity: [0, 1, 2][index],
      removed: [
        { client_refused: 1, supplier_out: 0 },
        { client_refused: 1, supplier_out: 1 },
        { client_refused: 0, supplier_out: 0 },
      ][index],
    }))
  );
  const stored = await f.storedItems(order);
  assert.deepEqual(view.totals, orderAmounts(stored));
  assert.deepEqual(view.originalTotals, orderAmounts(items));
});

const addLine = (product, quantity = 1, compositeId = product.compositeId) =>
  ({ compositeId, odId: product.odId, quantity });

const add = (order, lines, by = author()) =>
  changeOrderItems(strapi, order.id, { kind: "add", lines }, by);

for (const compositeId of [undefined, "obsolete-slug"]) {
  test(`a delayed supplier removal recognizes a legacy stock alias with ${compositeId} composite id`, async () => {
    const { order, items: [item], at } = await setup({ quantities: [1] });
    await f.orders().where("id", order.id).update({ order: JSON.stringify([{ ...item, compositeId }]) });
    const earlier = author();
    assert.equal((await add(order, [addLine(at(1))])).outcome, "changed");
    const before = await snapshot(order, [at(1)]);
    assert.equal((await remove(order, REASON.supplierOut, [line(1)], earlier)).outcome, "stale");
    assert.deepEqual(await snapshot(order, [at(1)]), before);
  });
}

test("a delayed supplier removal distinguishes exact products sharing an odId", async () => {
  const { order, at } = await setup({ quantities: [1] });
  const other = await f.catalog.bamboo();
  await f.products().where("document_id", other.documentId).update({ od_id: at(1).odId });
  const earlier = author();
  assert.equal((await add(order, [addLine({ ...other, odId: at(1).odId })])).outcome, "changed");
  assert.equal((await remove(order, REASON.supplierOut, [line(1)], earlier)).outcome, "changed");
  assert.deepEqual(await f.stock(at(1)), [0, 0, 0, 0]);
  assert.deepEqual(await f.stock(other), [4, 4, 4, 4]);
});

const afterProductRead = async (t, matches, removeItems, updateProduct) => {
  const runner = Object.getPrototypeOf(f.db.client.runner(f.products()));
  const { query } = runner;
  const read = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const barrier = t.mock.method(runner, "query", async function (request) {
    const result = await query.call(this, request);
    if (request.sql.includes('"products"') && matches(request)) {
      barrier.mock.restore();
      read.resolve();
      await resume.promise;
    }
    return result;
  });
  const removing = removeItems();
  try {
    await Promise.race([read.promise, removing.then(() => assert.fail("Missed the product read"))]);
    await updateProduct();
  } finally {
    resume.resolve();
  }
  await assertRejected(removing, "STOCK_BUSY");
};

for (const renamed of [false, true]) {
  test(`a key change between two stock lookups retries before ${renamed ? "leaving the line unmatched" : "refusing the stale zero"}`, {
    skip: !process.env.STRAPI_TEST_PG_URL,
  }, async (t) => {
    const product = await f.catalog.coal(6);
    const { documentId, odId } = product;
    product.compositeId = String(odId);
    await f.products().where("document_id", documentId).update({ composite_id: product.compositeId });
    const order = await f.createOrder([{ compositeId: product.compositeId, quantity: 2 }]);
    assert.equal((await add(order, [addLine(product)])).outcome, "changed");
    const earlier = author();
    const attempt = () => remove(order, REASON.supplierOut, [line(1, 1)], earlier);
    assert.equal((await remove(order, REASON.clientRefused, [line(2)])).outcome, "changed");
    const docs = strapi.documents("api::product.product");
    await docs.unpublish({ documentId, locale: "*" });
    const before = await snapshot(order, [product]);
    await afterProductRead(t, ({ method, bindings }) => method === "first" && bindings.includes(product.compositeId),
      attempt, () => docs.update({ documentId, locale: "uk", data: { slug: `first-${odId}`, ...(renamed && { name: "Other" }) } }));
    assert.deepEqual(await snapshot(order, [product]), before);
    const result = await attempt();
    if (renamed) {
      assert.equal(result.outcome, "changed");
      assert.equal(result.applied[0].stockEffect, "unmatched");
    } else {
      assert.equal(result.outcome, "stale");
      assert.deepEqual(await snapshot(order, [product]), before);
    }
    assert.deepEqual(await f.stock(product), [4, 4]);
  });
}

for (const missing of ["target", "newer change"]) {
  test(`a delayed zero retries if an unmatched ${missing} starts resolving during lock acquisition`, {
    skip: !process.env.STRAPI_TEST_PG_URL,
  }, async (t) => {
    const { order, items: [item], at } = await setup({ quantities: [2] });
    const product = at(1);
    await f.orders().where("id", order.id).update({ order: JSON.stringify([{ ...item, compositeId: undefined }]) });
    await add(order, [addLine(product)]);
    const earlier = author();
    const attempt = () => remove(order, REASON.supplierOut, [line(missing === "target" ? 1 : 2, 1)], earlier);
    assert.equal((await remove(order, REASON.clientRefused, [line(missing === "target" ? 2 : 1, 1)])).outcome, "changed");
    const rename = (name) => f.products().where("document_id", product.documentId).update({ name });
    await rename("Other");
    const before = await snapshot(order, [product]);
    await afterProductRead(t, ({ sql, bindings }) => sql.includes("distinct") && bindings.includes(product.odId),
      attempt, () => rename(item.name));
    assert.deepEqual(await snapshot(order, [product]), before);
    assert.equal((await attempt()).outcome, "stale");
    assert.deepEqual(await snapshot(order, [product]), before);
  });
}

test("a mixed supplier removal matches legacy aliases and leaves an unrelated name unmatched", async () => {
  const { order, items: [lower, higher], at } = await setup({ quantities: [2, 2] });
  const legacy = { ...lower, quantity: 1, compositeId: "old-slug" };
  const missing = { ...legacy, name: "Different product" };
  await f.orders().where("id", order.id).update({
    order: JSON.stringify([legacy, higher, { ...lower, quantity: 1 }, missing]),
  });
  assert.equal((await add(order, [addLine(at(2))])).outcome, "changed");
  const earlier = author();
  assert.equal((await remove(order, REASON.supplierOut, [line(5)], author(new Date()))).outcome, "changed");
  const held = await productRows(at(2));
  const lines = [line(1), line(2, 1), line(3), line(4)];
  const result = await remove(order, REASON.supplierOut, lines, earlier);
  assert.equal(result.outcome, "changed");
  assert.deepEqual(result.applied.map(({ position, stockEffect, stockBefore }) => [position, stockEffect, stockBefore]), [
    [1, "consumed", 0],
    [2, "consumed", 0],
    [3, "consumed", 3],
    [4, "unmatched", null],
  ]);
  assert.deepEqual(await f.stock(at(1)), [0, 0, 0, 0]);
  assert.deepEqual(await productRows(at(2)), held);
  assert.deepEqual(await remove(order, REASON.supplierOut, lines, earlier), { outcome: "done-before" });
});

for (const scenario of ["expired hold", "manual restock", "legacy target", "unresolved consumption", "distinct products"]) {
  test(`a delayed client release respects a newer supplier zero (${scenario})`, async () => {
    const { order, items: [first, second], at } = await setup({ quantities: [2, 2] });
    const product = at(1);
    const distinct = scenario === "distinct products";
    const target = scenario === "legacy target" ? { ...first, compositeId: "old" } : first;
    const alias = scenario === "unresolved consumption" ? { ...first, compositeId: undefined } : first;
    if (distinct) await f.products().where("document_id", at(2).documentId).update({ od_id: product.odId });
    await f.orders().where("id", order.id).update({
      order: JSON.stringify([{ ...target, quantity: 1 }, { ...second, odId: distinct ? product.odId : second.odId },
        { ...alias, quantity: 1 }]),
    });
    const earlier = author();
    const release = () => remove(order, REASON.clientRefused, distinct ? [line(1)] : [line(2, 1), line(1)], earlier);
    const zeroed = await remove(order, REASON.supplierOut, [line(distinct ? 2 : 3)], author(new Date()));
    assert.equal(zeroed.applied[0].stockEffect, "consumed");
    const rows = () => f.products().where("document_id", product.documentId);
    if (scenario === "expired hold") await rows().update({ restock_held_until: new Date(0) });
    if (scenario === "manual restock") await rows().update({ number_of: 8, stock_base: 8, restock_held_until: null });
    if (scenario === "unresolved consumption") await rows().update({ name: "Changed" });
    const before = await snapshot(order, [product, at(2)]);
    if (distinct) {
      assert.equal((await release()).outcome, "changed");
      assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
      assert.deepEqual(await f.stock(at(2)), [0, 0, 0, 0]);
    } else {
      assert.equal((await release()).outcome, "stale");
      assert.deepEqual(await snapshot(order, [product, at(2)]), before);
      assert.equal((await restore(order, [line(1)])).problems[0].code, "nothing-removed");
      assert.equal((await restore(order, [line(3)])).applied[0].stockEffect, "none");
      assert.deepEqual(await productRows(product), before.stock[0]);
    }
  });
}

test("adding the same product creates a separate position and redelivery leaves it alone", async () => {
  const { order, at } = await setup({ quantities: [1, 1] });
  const product = at(1);
  const by = author();
  const result = await add(order, [addLine(product, 2), addLine(product)], by);
  assert.equal(result.outcome, "changed");
  assert.deepEqual(result.applied.map(({ position, quantity }) => [position, quantity]), [[3, 2], [4, 1]]);
  assert.deepEqual(result.totals, { amount: 510, amountWithDiscount: 510 });
  assert.deepEqual(await add(order, [addLine(product, 2), addLine(product)], by), { outcome: "done-before" });
  assert.deepEqual(await f.stock(product), [1, 1, 1, 1]);
  const changes = await changesOf(order);
  assert.deepEqual(changes.map(({ position, action, stockEffect }) => [position, action, stockEffect]), [
    [3, "added", "reserved"], [4, "added", "reserved"],
  ]);
  const [record] = changes;
  assert.equal(record.quantity, 2);
  assert.equal(record.compositeId, product.compositeId);
  assert.equal(record.odId, product.odId);
  assert.equal(record.name, product.name);
  assert.equal(Number(record.price), 100);
  assert.equal(record.discount, 0);
  assert.equal(record.authorName, by.authorName);
  assert.equal(Number(record.authorId), by.authorId);
  assert.equal(Number(record.commentMessageId), by.commentMessageId);
  assert.match(record.summary, / ➕ 3\./);

  assert.equal((await remove(order, REASON.clientRefused, [line(3)])).outcome, "changed");
  assert.equal((await restore(order, [line(3)])).outcome, "changed");
  assert.deepEqual(await f.stock(product), [1, 1, 1, 1]);
  const view = await loadOrderView(strapi, order.id);
  assert.deepEqual(view.positions.map(({ position, quantity, added }) => [position, quantity, Boolean(added)]), [
    [1, 1, false], [2, 1, false], [3, 2, true], [4, 1, true],
  ]);
  assert.deepEqual(view.originalTotals, { amount: 210, amountWithDiscount: 210 });
  assert.deepEqual(view.totals, { amount: 510, amountWithDiscount: 510 });
});

test("addition uses server prices and the original promo rate for eligible products", async () => {
  const bamboo = await f.catalog.bamboo();
  const coal = await f.createProduct({ name: "Discounted coal", discount: 10 });
  const pod = await f.createProduct({ name: "Discounted pod", category: "pod", discount: 30 });
  const { tobacco } = await f.sharedRecords();
  const promo = await f.createPromocode({ categories: [tobacco.documentId] });
  const order = await f.createOrder([addLine(bamboo)], { promocode: promo.name });
  await strapi.documents("api::promocode.promocode").update({
    documentId: promo.documentId, status: "published", data: { discount: 50, numberOfUses: 0 },
  });
  const result = await add(order, [
    { ...addLine(bamboo, 1, `${bamboo.odId}-old-slug`), price: 1, discount: 100 },
    addLine(coal),
    addLine(pod),
  ]);
  assert.equal(result.outcome, "changed");
  const stored = await f.storedItems(order);
  assert.deepEqual(stored.slice(1).map(({ compositeId, price, discount }) => [compositeId, price, discount]), [
    [bamboo.compositeId, 300, 20], [coal.compositeId, 100, 10], [pod.compositeId, 100, 30],
  ]);
  assert.deepEqual(result.totals, { amount: 800, amountWithDiscount: 640 });
});

test("one unresolved URL or one shortage rolls back the entire addition", async () => {
  const { order, at } = await setup({ quantities: [1, 1] });
  const products = [at(1), at(2)];
  const missing = { compositeId: "999999-missing", odId: 999999, quantity: 1 };
  const result = await assertUnchanged(order, products, () => add(order, [addLine(at(1)), missing]));
  assert.deepEqual(result, {
    outcome: "rejected",
    productProblems: [{ code: "missing", compositeId: "999999-missing" }],
  });
  await assertUnchanged(order, products, () =>
    assertRejected(add(order, [addLine(at(1)), addLine(at(2), 5)]), "OUT_OF_STOCK")
  );
});

test("cancel, restore and stock consumption include an added position", async () => {
  const { order } = await setup({ quantities: [1] });
  const product = await f.catalog.bamboo();
  assert.equal((await add(order, [addLine(product, 2)])).outcome, "changed");
  assert.deepEqual(await f.stock(product), [3, 3, 3, 3]);
  await f.updateOrder(order, { orderStatus: CANCELLED });
  assert.deepEqual(await f.stock(product), [5, 5, 5, 5]);
  assert.deepEqual(await add(order, [addLine(product)]), { outcome: "cancelled" });
  await f.updateOrder(order, { orderStatus: PROCESSING });
  assert.deepEqual(await f.stock(product), [3, 3, 3, 3]);
  const result = await consumeOrderStock(strapi, order.id);
  assert.deepEqual(result.zeroed.find(({ name }) => name === product.name), { name: product.name, stockBefore: 3 });
  assert.deepEqual(await f.stock(product), [0, 0, 0, 0]);
  assert.equal((await add(order, [addLine(product)])).applied[0].stockEffect, "none");
  assert.deepEqual(await f.stock(product), [0, 0, 0, 0]);
});

test("addition preserves a removed position and uses the next snapshot number", async () => {
  const { order, at } = await setup({ quantities: [1, 1] });
  assert.equal((await remove(order, REASON.clientRefused, [line(1)])).outcome, "changed");
  assert.equal((await add(order, [addLine(at(2))])).applied[0].position, 3);
  assert.deepEqual((await f.storedItems(order)).map(({ position }) => position), [2, 3]);
  assert.equal((await restore(order, [line(1)])).outcome, "changed");
  assert.deepEqual((await f.storedItems(order)).map(({ position }) => position), [1, 2, 3]);
});

test("all item commands reject a price changed in admin after taking the snapshot", async () => {
  const { order, at } = await setup();
  await remove(order, REASON.clientRefused, [line(2, 1)]);
  await f.updateOrder(order, { orderStatus: CANCELLED });
  const items = await f.storedItems(order);
  items[1].price += 600;
  await f.updateOrder(order, { order: items });
  await f.updateOrder(order, { orderStatus: PROCESSING });
  for (const command of [
    () => add(order, [addLine(at(1))]),
    () => remove(order, REASON.clientRefused, [line(2)]),
    () => restore(order, [line(2)]),
  ]) {
    const result = await assertUnchanged(order, [at(1), at(2), at(3)], command);
    assert.deepEqual(result, { outcome: "edited" });
  }
});

test("the addition log detects edits to an added line and its snapshot", async () => {
  const { order, at } = await setup({ quantities: [1, 1] });
  await add(order, [addLine(at(1))]);
  const row = await f.orderRow(order);
  const current = await f.storedItems(order);
  const original = typeof row.original_items === "string" ? JSON.parse(row.original_items) : row.original_items;
  for (const patch of [
    { discount: 10 },
    { compositeId: at(2).compositeId, odId: at(2).odId },
  ]) {
    await f.orders().where("id", order.id).update({
      order: JSON.stringify([...current.slice(0, 2), { ...current[2], ...patch }]),
      original_items: JSON.stringify([...original.slice(0, 2), { ...original[2], ...patch }]),
    });
    const result = await assertUnchanged(order, [at(1), at(2)], () =>
      remove(order, REASON.clientRefused, [line(3)])
    );
    assert.deepEqual(result, { outcome: "edited" });
  }
});

test("a draft exact match cannot fall back to a published product with the same odId", async () => {
  const { order, at } = await setup({ quantities: [1, 1] });
  const draft = await f.createProduct({ name: "Draft coal", publish: false });
  await f.products().where("document_id", draft.documentId).update({ od_id: at(1).odId });
  const result = await assertUnchanged(order, [at(1), at(2), draft], () =>
    add(order, [addLine(at(2)), addLine({ ...draft, odId: at(1).odId })])
  );
  assert.deepEqual(result, {
    outcome: "rejected",
    productProblems: [{ code: "unpublished", compositeId: draft.compositeId }],
  });
});

test("an unpublished promo still supplies eligibility for the original rate", async () => {
  const bamboo = await f.catalog.bamboo();
  const { tobacco } = await f.sharedRecords();
  const promo = await f.createPromocode({ categories: [tobacco.documentId] });
  const order = await f.createOrder([addLine(bamboo)], { promocode: promo.name });
  await strapi.documents("api::promocode.promocode").unpublish({ documentId: promo.documentId });
  const result = await add(order, [addLine(bamboo)]);
  assert.deepEqual(result.totals, { amount: 600, amountWithDiscount: 480 });
  assert.equal((await f.storedItems(order))[1].discount, 20);
  assert.equal(result.missingPromocode, undefined);
});

test("the addition rejects a quantity above the order limit before moving stock", async () => {
  const { order, at } = await setup({ quantities: [1], stock: 50 });
  await assertUnchanged(order, [at(1)], () =>
    assert.rejects(add(order, [addLine(at(1), 21)]), /Invalid product or quantity/)
  );
  assert.equal((await add(order, [addLine(at(1), 20)])).applied[0].quantity, 20);
});

test("numeric article additions enforce identity and the quantity limit across repeated lines", async () => {
  const { order, at } = await setup({ quantities: [1, 1], stock: 50 });
  const products = [at(1), at(2)];
  const article = { odId: at(1).odId, quantity: 1 };
  for (const invalid of [
    { odId: 0 }, { odId: 2147483648 }, { odId: String(article.odId) }, { odId: 1.5 },
    { quantity: 0 }, { quantity: 21 }, { quantity: 1.5 }, { compositeId: "" }, { compositeId: null },
  ]) {
    await assertUnchanged(order, products, () =>
      assert.rejects(add(order, [article, { ...article, ...invalid }]), /Invalid product or quantity/));
  }
  for (const lines of [
    Array(21).fill(article),
    [{ ...article, quantity: 20 }, article],
    [addLine(at(1), 20), addLine(at(1), 1, `${article.odId}-old`)],
    [{ ...article, compositeId: at(2).compositeId }],
  ]) {
    const result = await assertUnchanged(order, products, () => add(order, lines));
    assert.equal(result.outcome, "rejected");
  }
  assert.equal((await add(order, [{ ...article, quantity: 19 }, article])).outcome, "changed");
  assert.deepEqual(await f.stock(at(1)), [29, 29, 29, 29]);
});

test("a draft numeric article cannot borrow a published product through its composite key", async (t) => {
  const { order, at } = await setup({ quantities: [1] });
  const draft = await f.createProduct({ name: "Draft key", publish: false });
  t.after(async () => {
    await f.products().where("document_id", draft.documentId).update({ composite_id: draft.compositeId });
  });
  await f.products().where("document_id", draft.documentId).update({ composite_id: at(1).compositeId });
  const result = await assertUnchanged(order, [at(1), draft], () =>
    add(order, [{ odId: at(1).odId, quantity: 1 }, { odId: draft.odId, quantity: 1 }]));
  assert.equal(result.outcome, "rejected");
  assert.ok(result.productProblems.some(({ code }) => code === "unpublished"));
});

test("numeric article additions check availability even when the order holds no stock", async () => {
  const { order, at } = await setup({ quantities: [1] });
  await consumeOrderStock(strapi, order.id);
  const article = { odId: at(1).odId, quantity: 1 };
  await assertUnchanged(order, [at(1)], () => assertRejected(add(order, [article]), "OUT_OF_STOCK"));
  await f.setStock(at(1), 1);
  await assertUnchanged(order, [at(1)], () => assertRejected(add(order, [article, article]), "OUT_OF_STOCK"));
  assert.equal((await add(order, [article])).applied[0].stockEffect, "none");
  assert.deepEqual(await f.stock(at(1)), [1, 1, 1, 1]);
});

test("a numeric article and its link cannot reserve another document under a shared stock key", async (t) => {
  const { order, at } = await setup({ quantities: [1, 1] });
  const other = () => f.products().where("document_id", at(2).documentId);
  t.after(async () => {
    await other().update({ composite_id: at(2).compositeId });
  });
  await other().update({ composite_id: at(1).compositeId });
  for (const request of [addLine(at(1)), { odId: at(1).odId, quantity: 1 }]) {
    const result = await assertUnchanged(order, [at(1), at(2)], () => add(order, [request]));
    assert.equal(result.outcome, "rejected");
    assert.equal(result.productProblems[0].code, "ambiguous");
  }
});

test("article and link use the same frozen cost fallback when one translation has no article", async () => {
  const { order } = await f.createCostOrder();
  const product = await f.createProduct({ name: "Local", ruName: "Local", price: 100, purchasePrice: 50, stock: 4 });
  await f.linkSupplier(product);
  assert.equal(await f.products().where({ document_id: product.documentId, locale: "ru" })
    .whereNotNull("published_at").update({ od_id: null }), 1);
  for (const request of [addLine(product), { odId: product.odId, quantity: 1 }]) {
    assert.equal((await add(order, [request])).outcome, "changed");
    const { price, promoPricing } = (await f.storedItems(order)).at(-1);
    assert.equal(price, 100);
    assert.deepEqual(promoPricing, { status: "fallback", packingKop: 0 });
  }
  assert.deepEqual(await f.stock(product), [2, 2, 2, 2]);
});

test("numeric article additions use the agreed cost terms after promo deletion and keep the snapshot", async () => {
  const { order, cost } = await f.createCostOrder();
  const [promo] = await strapi.db.query("api::promocode.promocode").findMany({ where: { name: order.data.promocode } });
  await strapi.documents("api::promocode.promocode").delete({ documentId: promo.documentId });
  await f.products().where("document_id", cost.documentId).update({ purchase_price: 112.34 });
  const result = await add(order, [{ odId: cost.odId, quantity: 2 }]);
  assert.equal(result.outcome, "changed");
  assert.equal(result.applied[0].amount, 224.68);
  assert.equal(result.totals.amountWithDiscount, 631.58);
  const lines = (await f.storedItems(order)).filter(({ odId }) => odId === cost.odId);
  assert.deepEqual(lines.map(({ price, promoPricing }) => [price, promoPricing]), [
    [123.45, { status: "cost", packingKop: 2000 }], [112.34, { status: "cost", packingKop: 2000 }],
  ]);
  assert.deepEqual(await f.stock(cost), [4, 4]);
});

test("only marked cost lines keep kopecks, and packing is included once in both totals", () => {
  const item = { price: 123.45, quantity: 2, discount: 0 };
  const cost = { ...item, promoPricing: { status: "cost", packingKop: 2000 } };
  assert.deepEqual(orderAmounts([item]), { amount: 246, amountWithDiscount: 246 });
  assert.deepEqual(orderAmounts([{ price: 399, quantity: 2, discount: 12 }]), { amount: 798, amountWithDiscount: 702 });
  assert.deepEqual(orderAmounts([cost, { ...cost, quantity: 1 }]), { amount: 390.35, amountWithDiscount: 390.35 });
  assert.deepEqual(orderAmounts([cost, { price: 100, quantity: 1, discount: 10 }, { price: 50, quantity: 1 }]), {
    amount: 416.9, amountWithDiscount: 406.9,
  });
});

test("removal, restore and additions preserve the agreed scope, original prices and one packing charge", async () => {
  const { quotePromocode } = require("../src/api/order/utils/order-pricing.js");
  const { coal, tobacco } = await f.sharedRecords();
  const cost = await f.createProduct({ name: "Agreed", price: 200, purchasePrice: 123.45, stock: 10 });
  const fallback = await f.createProduct({ name: "Exception", price: 100, discount: 10 });
  const regular = await f.createProduct({ name: "Unselected", price: 50, category: "tobacco", purchasePrice: 30, stock: 4 });
  for (const product of [cost, fallback, regular]) await f.linkSupplier(product);
  const promo = await f.createPromocode({ usePurchasePrice: true, categories: [coal.documentId] });
  const items = [addLine(cost, 2), addLine(fallback), addLine(regular)];
  const { quoteId } = await quotePromocode(strapi, { name: promo.name, items });
  const order = await f.createOrder([{ ...items[0], promoQuoteId: quoteId }, ...items.slice(1)], { promocode: promo.name });
  const first = await f.storedItems(order);
  const position = first.findIndex((item) => item.compositeId === cost.compositeId) + 1;
  assert.deepEqual(orderAmounts(first), { amount: 416.9, amountWithDiscount: 406.9 });
  assert.deepEqual(first.find((item) => item.compositeId === fallback.compositeId).promoPricing, { status: "fallback", packingKop: 0 });
  assert.deepEqual(first.find((item) => item.compositeId === regular.compositeId).promoPricing, { status: "regular", packingKop: 0 });

  const promos = strapi.documents("api::promocode.promocode");
  await promos.update({ documentId: promo.documentId, status: "published", data: { usePurchasePrice: false, categories: [tobacco.documentId] } });
  await f.products().where("document_id", cost.documentId).update({ purchase_price: 112.34 });
  strapi.config.set("order-report.packingFee", 55);
  try {
    assert.equal((await remove(order, REASON.clientRefused, [line(position, 1)])).totals.amountWithDiscount, 283.45);
    assert.equal((await remove(order, REASON.clientRefused, [line(position)])).totals.amountWithDiscount, 140);
    assert.equal((await restore(order, [line(position)])).totals.amountWithDiscount, 406.9);
    const added = await add(order, [addLine(cost, 2), addLine(regular)]);
    assert.deepEqual(added.applied.map((item) => item.amount), [224.68, 50]);
    assert.equal(added.totals.amountWithDiscount, 681.58);
    await promos.delete({ documentId: promo.documentId });
    const next = await add(order, [addLine(cost)]);
    assert.equal(next.missingPromocode, undefined);
    assert.equal(next.applied[0].amount, 112.34);
    assert.equal(next.totals.amountWithDiscount, 793.92);
    assert.equal((await remove(order, REASON.clientRefused, [line(position), line(4), line(6)])).totals.amountWithDiscount, 190);
    assert.equal((await restore(order, [line(4)])).totals.amountWithDiscount, 434.68);
    const view = await loadOrderView(strapi, order.id);
    assert.equal(view.originalTotals.amountWithDiscount, 406.9);
    assert.deepEqual(view.positions[3].promoPricing, { status: "cost", packingKop: 2000 });
    assert.equal(view.totals.amountWithDiscount, 434.68);
    const restored = (await f.storedItems(order)).find((item) => item.position === 4);
    assert.equal(restored.price, 112.34);
    assert.deepEqual(restored.promoPricing, { status: "cost", packingKop: 2000 });
  } finally {
    strapi.config.set("order-report.packingFee", 20);
  }
});

test("a pod added after the code gains its category gets the original percentage", async () => {
  const { coal, pod } = await f.sharedRecords();
  const product = await f.createProduct({ name: "Coal", price: 100 });
  const promo = await f.createPromocode({ categories: [coal.documentId], discount: 20 });
  const order = await f.createOrder([addLine(product)], { promocode: promo.name });
  await strapi.documents("api::promocode.promocode").update({
    documentId: promo.documentId, status: "published",
    data: { categories: [coal.documentId, pod.documentId], discount: 50 },
  });
  const device = await f.createProduct({ name: "Device", category: "pod", price: 200, discount: 10 });
  const result = await add(order, [addLine(device)]);
  assert.equal(result.applied[0].amount, 160);
  assert.deepEqual(result.totals, { amount: 300, amountWithDiscount: 240 });
  const [original, added] = await f.storedItems(order);
  assert.deepEqual([original.discount, added.discount], [20, 20]);
});

test("adding pods to a code later leaves earlier purchase-price orders in their original scope", async () => {
  const { order } = await f.createCostOrder();
  const { pod, coal } = await f.sharedRecords();
  const promos = strapi.documents("api::promocode.promocode");
  const promo = await promos.findFirst({ filters: { name: order.data.promocode }, status: "published" });
  await promos.update({
    documentId: promo.documentId, status: "published", data: { categories: [coal.documentId, pod.documentId] },
  });
  const product = await f.createProduct({ name: "New device", category: "pod", price: 200, purchasePrice: 80, discount: 10 });
  await f.linkSupplier(product);
  const before = await f.storedItems(order);
  const result = await add(order, [addLine(product)]);
  assert.equal(result.applied[0].amount, 180);
  const after = await f.storedItems(order);
  assert.deepEqual(after.slice(0, before.length), before.map((item, index) => ({ ...item, position: index + 1 })));
  assert.deepEqual(after.at(-1).promoPricing, { status: "regular", packingKop: 0 });
});

test("turning an existing code into a cost code does not change percentage orders", async () => {
  const { coal } = await f.sharedRecords();
  const product = await f.createProduct({ name: "Old purchase", price: 399, purchasePrice: 123.45, stock: 3 });
  const promo = await f.createPromocode({ categories: [coal.documentId], discount: 12 });
  const order = await f.createOrder([addLine(product)], { promocode: promo.name });
  await strapi.documents("api::promocode.promocode").update({
    documentId: promo.documentId, status: "published", data: { usePurchasePrice: true },
  });
  const result = await add(order, [addLine(product)]);
  assert.deepEqual(result.totals, { amount: 798, amountWithDiscount: 702 });
  assert.equal((await f.storedItems(order))[1].promoPricing, undefined);
});
