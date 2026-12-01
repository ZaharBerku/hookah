import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";
import {
  CANCELLED,
  ORDER_UID,
  PROCESSING,
  assertRejected,
  captureErrorLogs,
  createOrderFixtures,
} from "./order-fixtures.mjs";
import { dialect, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { LOCK_WAIT } = require("../src/api/order/utils/order-stock.js");

const skip =
  dialect !== "postgres" &&
  "row locks and lock timeouts need Postgres: set STRAPI_TEST_PG_URL";

describe("order stock locks on Postgres", { skip }, () => {
  let app;
  let strapi;
  let f;

  before(async () => {
    app = await startStrapi({ name: "order_locks" });
    strapi = app.strapi;
    f = createOrderFixtures(strapi);
  });
  after(() => app?.stop());

  const withLockBudget = async (budgetMs, action) => {
    const original = LOCK_WAIT.budgetMs;
    LOCK_WAIT.budgetMs = budgetMs;
    try {
      return await action();
    } finally {
      LOCK_WAIT.budgetMs = original;
    }
  };

  const holdRows = async (query) => {
    const holder = await f.db.transaction();
    await query(
      holder(strapi.db.metadata.get("api::product.product").tableName)
    )
      .forUpdate()
      .select("id");
    return holder;
  };

  const holdProduct = (product) =>
    holdRows((rows) => rows.where("document_id", product.documentId));

  const backendPid = async (trx) =>
    (await trx.raw("select pg_backend_pid() as pid")).rows[0].pid;

  const firstLockBlockers = async () => {
    const deadline = Date.now() + 200;
    while (Date.now() < deadline) {
      const { rows } = await f.db.raw(
        "select pg_blocking_pids(pid) as blockers from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()"
      );
      if (rows.length) return rows[0].blockers;
      await new Promise((done) => setTimeout(done, 5));
    }
    return [];
  };

  const waitForLockWaiter = async () => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const { rows } = await f.db.raw(
        "select count(*)::int as waiting from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()"
      );
      if (rows[0].waiting > 0) return;
      await new Promise((done) => setTimeout(done, 5));
    }
    throw new Error("nothing waited for a row lock");
  };

  const duringPublish = async (product, action) => {
    let published;
    const publishedSignal = new Promise((done) => (published = done));
    let release;
    const gate = new Promise((done) => (release = done));
    const publish = strapi.db
      .transaction(async () => {
        await strapi
          .documents("api::product.product")
          .publish({ documentId: product.documentId, locale: "uk" });
        published();
        await gate;
      })
      .finally(() => published());
    await publishedSignal;
    const outcome = action().then(
      () => assert.fail("expected the action to be refused"),
      (error) => error
    );
    try {
      await waitForLockWaiter();
    } finally {
      release();
      await publish;
    }
    return outcome;
  };

  const releaseAfter = (holder, ms) =>
    new Promise((done) => setTimeout(done, ms)).then(() => holder.rollback());

  const timed = async (action) => {
    const started = Date.now();
    const result = await action();
    return { result, elapsed: Date.now() - started };
  };

  test("a create blocked by held product locks gives up within one budget for all items", async () => {
    const bamboo = await f.catalog.bamboo();
    const coal = await f.catalog.coal();
    const [first, second] = [bamboo, coal].sort((a, b) =>
      a.compositeId < b.compositeId ? -1 : 1
    );
    const orders = await f.orderCount();
    const firstHolder = await holdProduct(first);
    const secondHolder = await holdProduct(second);
    const released = releaseAfter(firstHolder, 250);
    const logs = captureErrorLogs(strapi);
    try {
      const { elapsed } = await timed(() =>
        withLockBudget(400, () =>
          assertRejected(
            f.createOrder([
              { compositeId: second.compositeId, quantity: 1 },
              { compositeId: first.compositeId, quantity: 1 },
            ]),
            "STOCK_BUSY"
          )
        )
      );
      assert.ok(elapsed >= 350 && elapsed < 750, `${elapsed} ms`);
    } finally {
      logs.restore();
      await released;
      await secondHolder.rollback();
    }
    assert.deepEqual(logs.logged, []);
    assert.equal(await f.orderCount(), orders);
    assert.deepEqual(await f.stock(bamboo), [5, 5, 5, 5]);
    assert.deepEqual(await f.stock(coal), [2, 2, 2, 2]);
    await f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]);
    assert.deepEqual(await f.stock(coal), [1, 1, 1, 1]);
  });

  test("waits on several rows of one product share the budget and start with the lowest id", async () => {
    const coal = await f.catalog.coal();
    const rows = await f.rowsOf(coal.documentId);
    const lowest = rows[0].id;
    const highest = rows.at(-1).id;
    await f.products().where("id", lowest).update({ number_of: 2 });
    const firstHolder = await holdRows((query) => query.where("id", lowest));
    const secondHolder = await holdRows((query) => query.where("id", highest));
    const firstPid = await backendPid(firstHolder);
    const released = releaseAfter(firstHolder, 250);
    const orders = await f.orderCount();
    try {
      const { result, elapsed } = await timed(() =>
        withLockBudget(400, () =>
          Promise.all([
            firstLockBlockers(),
            assertRejected(
              f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]),
              "STOCK_BUSY"
            ),
          ])
        )
      );
      assert.deepEqual(result[0], [firstPid]);
      assert.ok(elapsed >= 350 && elapsed < 750, `${elapsed} ms`);
    } finally {
      await released;
      await secondHolder.rollback();
    }
    assert.equal(await f.orderCount(), orders);
    assert.deepEqual(await f.stock(coal), [2, 2, 2, 2]);
    await f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]);
    assert.deepEqual(await f.stock(coal), [1, 1, 1, 1]);
  });

  test("an order racing a product publish is busy, not out of stock, and a retry moves every row once", async () => {
    const coal = await f.catalog.coal();
    const orders = await f.orderCount();
    const error = await duringPublish(coal, () =>
      f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }])
    );
    assert.equal(error.details?.code, "STOCK_BUSY", error.message);
    assert.equal(await f.orderCount(), orders);
    assert.deepEqual(await f.stock(coal), [2, 2, 2, 2]);
    await f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]);
    assert.deepEqual(await f.stock(coal), [1, 1, 1, 1]);
  });

  test("a cancel or restore racing a product publish is busy and moves no stock", async () => {
    const coal = await f.catalog.coal();
    const order = await f.createOrder([
      { compositeId: coal.compositeId, quantity: 1 },
    ]);
    const cancel = await duringPublish(coal, () =>
      f.updateOrder(order, { orderStatus: CANCELLED })
    );
    assert.equal(cancel.details?.code, "STOCK_BUSY", cancel.message);
    assert.equal(await f.statusOf(order), PROCESSING);
    assert.equal(await f.isReserved(order), true);
    assert.deepEqual(await f.stock(coal), [1, 1, 1, 1]);
    await f.updateOrder(order, { orderStatus: CANCELLED });
    assert.deepEqual(await f.stock(coal), [2, 2, 2, 2]);
    const restore = await duringPublish(coal, () =>
      f.updateOrder(order, { orderStatus: PROCESSING })
    );
    assert.equal(restore.details?.code, "STOCK_BUSY", restore.message);
    assert.equal(await f.statusOf(order), CANCELLED);
    assert.equal(await f.isReserved(order), false);
    assert.deepEqual(await f.stock(coal), [2, 2, 2, 2]);
    await f.updateOrder(order, { orderStatus: PROCESSING });
    assert.deepEqual(await f.stock(coal), [1, 1, 1, 1]);
  });

  test("a real deadlock with another writer answers busy and leaves nothing behind", async () => {
    const coal = await f.catalog.coal();
    const rows = await f.rowsOf(coal.documentId);
    const table = strapi.db.metadata.get("api::product.product").tableName;
    const orders = await f.orderCount();
    const holder = await holdRows((query) => query.where("id", rows.at(-1).id));
    const logs = captureErrorLogs(strapi);
    const started = Date.now();
    const create = assertRejected(
      f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]),
      "STOCK_BUSY"
    );
    try {
      await waitForLockWaiter();
      const holderWait = holder(table)
        .where("id", rows[0].id)
        .forUpdate()
        .select("id")
        .then(() => "locked");
      const error = await create;
      assert.match(error.message, /being changed by another request/);
      assert.ok(Date.now() - started < 5000, `${Date.now() - started} ms`);
      assert.equal(await holderWait, "locked");
    } finally {
      logs.restore();
      await holder.rollback();
    }
    assert.deepEqual(logs.logged, []);
    assert.equal(await f.orderCount(), orders);
    assert.deepEqual(await f.stock(coal), [2, 2, 2, 2]);
  });

  test("a line found by odId only waits for what is left of the lock budget", async () => {
    const bamboo = await f.catalog.bamboo();
    const line = {
      compositeId: bamboo.compositeId,
      odId: bamboo.odId,
      name: "Bamboo",
      quantity: 1,
    };
    const active = await f.insertOrder({
      status: PROCESSING,
      stock_reserved: true,
      order: [line],
    });
    const cancelled = await f.insertOrder({
      status: CANCELLED,
      stock_reserved: false,
      order: [line],
    });
    const replacement = await f.createProduct({ name: "Bamboo", stock: 5 });
    for (const [order, status] of [
      [active, CANCELLED],
      [cancelled, PROCESSING],
    ]) {
      const renaming = await f.db.transaction();
      await renaming(strapi.db.metadata.get("api::product.product").tableName)
        .where("document_id", bamboo.documentId)
        .update({ composite_id: `${bamboo.compositeId}-old`, od_id: -1 });
      await f
        .products()
        .where("document_id", replacement.documentId)
        .update({ od_id: bamboo.odId });
      const holder = await holdProduct(replacement);
      const renamed = new Promise((done) => setTimeout(done, 250)).then(() =>
        renaming.commit()
      );
      try {
        const { elapsed } = await timed(() =>
          withLockBudget(400, () =>
            assertRejected(
              f.updateOrder(order, { orderStatus: status }),
              "STOCK_BUSY"
            )
          )
        );
        assert.ok(elapsed >= 350 && elapsed < 750, `${elapsed} ms`);
      } finally {
        await renamed;
        await holder.rollback();
      }
      assert.notEqual(await f.statusOf(order), status);
      assert.deepEqual(await f.stock(replacement), [5, 5]);
      await f
        .products()
        .where("document_id", bamboo.documentId)
        .update({ composite_id: bamboo.compositeId, od_id: bamboo.odId });
      await f
        .products()
        .where("document_id", replacement.documentId)
        .update({ od_id: null });
    }
  });

  test("a cancel blocked by a held product lock is rejected and changes nothing", async () => {
    const coal = await f.catalog.coal();
    const order = await f.createOrder([
      { compositeId: coal.compositeId, quantity: 1 },
    ]);
    const holder = await holdProduct(coal);
    try {
      await withLockBudget(300, () =>
        assertRejected(
          f.updateOrder(order, { orderStatus: CANCELLED, address: "Changed" }),
          "STOCK_BUSY"
        )
      );
    } finally {
      await holder.rollback();
    }
    assert.equal(await f.statusOf(order), PROCESSING);
    assert.notEqual((await f.orderRow(order)).address, "Changed");
    assert.equal(await f.isReserved(order), true);
    assert.deepEqual(await f.stock(coal), [1, 1, 1, 1]);
  });

  test("the reservation caps lock and statement waits at twenty seconds", async () => {
    const coal = await f.catalog.coal();
    const table = strapi.db.metadata.get("api::product.product").tableName;
    await f.db.raw(
      "create table order_lock_seen (lock_timeout text, statement_timeout text)"
    );
    await f.db
      .raw(`create function order_lock_seen_record() returns trigger as $$
      begin
        insert into order_lock_seen values (current_setting('lock_timeout'), current_setting('statement_timeout'));
        return new;
      end $$ language plpgsql`);
    await f.db.raw(
      `create trigger order_lock_seen_trigger before update on ?? for each row execute function order_lock_seen_record()`,
      [table]
    );
    try {
      await f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]);
    } finally {
      await f.db.raw("drop trigger order_lock_seen_trigger on ??", [table]);
      await f.db.raw("drop function order_lock_seen_record()");
    }
    const seen = await f.db("order_lock_seen");
    await f.db.raw("drop table order_lock_seen");
    assert.equal(LOCK_WAIT.budgetMs, 20 * 1000);
    assert.equal(seen.length, 4);
    for (const row of seen) {
      const ms = row.lock_timeout.endsWith("ms")
        ? Number.parseInt(row.lock_timeout, 10)
        : Number.parseInt(row.lock_timeout, 10) * 1000;
      assert.ok(ms > 19 * 1000 && ms <= 20 * 1000, row.lock_timeout);
      assert.equal(row.statement_timeout, row.lock_timeout);
    }
  });

  test("the reservation leaves the caller's transaction timeouts as they were", async () => {
    const coal = await f.catalog.coal();
    const seen = await strapi.db.transaction(async ({ trx }) => {
      await trx.raw("set local lock_timeout = '7s'");
      await strapi.db.query(ORDER_UID).create({
        data: {
          name: "Nested",
          order: [{ compositeId: coal.compositeId, quantity: 1 }],
        },
      });
      const lock = (await trx.raw("show lock_timeout")).rows[0].lock_timeout;
      const statement = (await trx.raw("show statement_timeout")).rows[0]
        .statement_timeout;
      return { lock, statement };
    });
    assert.deepEqual(seen, { lock: "7s", statement: "0" });
    assert.deepEqual(await f.stock(coal), [1, 1, 1, 1]);
  });

  test("a save that fails after the stock moved rolls back the status and the stock with it", async () => {
    const coal = await f.catalog.coal();
    const order = await f.createOrder([
      { compositeId: coal.compositeId, quantity: 1 },
    ]);
    await assert.rejects(
      f.updateOrder(order, {
        orderStatus: CANCELLED,
        promocodeDiscount: 2 ** 31,
      }),
      /out of range/
    );
    assert.equal(await f.statusOf(order), PROCESSING);
    assert.equal(await f.isReserved(order), true);
    assert.deepEqual(await f.stock(coal), [1, 1, 1, 1]);
  });
});
