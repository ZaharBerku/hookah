import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, describe, test } from "node:test";

const require = createRequire(import.meta.url);
const { Database } = require("@strapi/database");
const knex = require("knex");
const lifecycles = require("../src/api/order/content-types/order/lifecycles.js");
const orderSchema = require("../src/api/order/content-types/order/schema.json");
const productSchema = require("../src/api/product/content-types/product/schema.json");
const notificationRoutes = require("../src/api/order/routes/notification.js");
const createOrderController = require("../src/api/order/controllers/order.js");
const {
  LOCK_WAIT,
  ORDER_UID,
  RESERVATION_CLOCK,
  RESERVATION_MAX_AGE_MS,
  getStockItems,
  reserveStockForOrder,
} = require("../src/api/order/utils/order-stock.js");
const {
  NOTIFY_CLAIM_TTL_MS,
  claimOrderNotification,
  markOrderNotified,
} = require("../src/api/order/utils/order-notification.js");

const BAMBOO = "10-bamboo";
const COAL = "20-coal";
const GONE = "30-gone";
const LEGACY_A = "legacy-a";
const LEGACY_B = "legacy-b";
const CANCELLED = "Скасовано";
const PROCESSING = "В обробці";
const DONE = "Виконано";

const sqliteDirectory = mkdtempSync(join(tmpdir(), "order-stock-"));
after(() => rmSync(sqliteDirectory, { recursive: true, force: true }));

const dialects = [
  {
    name: "sqlite",
    connection: {
      client: "sqlite",
      connection: { filename: join(sqliteDirectory, "orders.db") },
      useNullAsDefault: true,
    },
  },
];
if (process.env.ORDER_STOCK_PG_URL) {
  const schema = `order_stock_test_${process.pid}_${Date.now()}`;
  const connection = {
    client: "postgres",
    connection: { connectionString: process.env.ORDER_STOCK_PG_URL, schema },
    searchPath: [schema],
    pool: { min: 0, max: 10 },
  };
  dialects.push({
    name: "postgres",
    connection,
    async prepare(db) {
      await db.raw("create schema if not exists ??", [schema]);
    },
    async cleanup() {
      const db = knex({ ...connection, pool: { min: 0, max: 1 } });
      try {
        await db.raw("drop schema if exists ?? cascade", [schema]);
      } finally {
        await db.destroy();
      }
    },
  });
}

const productColumns = {
  compositeId: "composite_id",
  odId: "od_id",
  numberOf: "number_of",
  name: "name",
};

test("the order schema declares a column-level unique index for the idempotency key", () => {
  assert.equal(orderSchema.attributes.idempotencyKey.column.unique, true);
});

test("the order schema stores the last name and the notification timestamps", () => {
  assert.equal(orderSchema.attributes.lastName.type, "string");
  assert.equal(orderSchema.attributes.notifiedAt.type, "datetime");
  assert.equal(orderSchema.attributes.notifyClaimedAt.type, "datetime");
});

test("a notification claim outlives the storefront delivery timeout", () => {
  assert.ok(NOTIFY_CLAIM_TTL_MS >= 60 * 1000);
});

test("product stock cannot be saved below zero from the admin", () => {
  assert.equal(productSchema.attributes.numberOf.min, 0);
});

test("the notification routes are POSTs on their own actions", () => {
  assert.deepEqual(
    notificationRoutes.routes.map(({ method, path, handler }) => ({
      method,
      path,
      handler,
    })),
    [
      {
        method: "POST",
        path: "/orders/:id/mark-notified",
        handler: "order.markNotified",
      },
      {
        method: "POST",
        path: "/orders/:id/claim-notification",
        handler: "order.claimNotification",
      },
    ]
  );
});

const STRAPI_4_HARNESS_SKIP =
  "uses the Strapi 4 @strapi/database API (Database.init, transformContentTypes) and bypasses the Document Service; needs a port to a real Strapi 5 integration test";

for (const dialect of dialects) {
  describe(dialect.name, { skip: STRAPI_4_HARNESS_SKIP }, () => {
    let orders;
    let db;
    let logged;
    let failDeletes;

    const productMetadata = {
      tableName: "products",
      attributes: Object.fromEntries(
        Object.entries(productColumns).map(([key, columnName]) => [
          key,
          { columnName },
        ])
      ),
    };

    const productRepository = (uid) => ({
      async findMany({ where }) {
        const query = db("products").join(
          "categories",
          "categories.id",
          "products.category_id"
        );
        query.where((builder) => {
          for (const condition of where.$or) {
            if (condition.compositeId) {
              builder.orWhereIn(
                "products.composite_id",
                condition.compositeId.$in
              );
            }
            if (condition.odId) {
              builder.orWhereIn("products.od_id", condition.odId.$in);
            }
          }
        });
        const rows = await query.select(
          "products.id",
          "products.name",
          "products.price",
          "products.discount",
          "products.composite_id as compositeId",
          "products.od_id as odId",
          "products.locale",
          "products.number_of as numberOf",
          "categories.name as categoryName"
        );
        return rows.map(({ categoryName, price, ...row }) => ({
          ...row,
          price: Number(price),
          category: { name: categoryName },
        }));
      },
      async findOne({ where }) {
        const row = await db("promocodes").where({ name: where.name }).first();
        if (!row || row.published_at === null) return null;
        return {
          name: row.name,
          discount: row.discount,
          dateStart: row.date_start,
          dateEnd: row.date_end,
          minAmount: row.min_amount,
          numberOfUses: row.number_of_uses,
          categories: JSON.parse(row.categories).map((name) => ({ name })),
        };
      },
    });

    const orderRepository = () => {
      const repository = orders.query(ORDER_UID);
      return {
        findOne: (params) => repository.findOne(params),
        updateMany: (params) => repository.updateMany(params),
        delete: async (params) => {
          if (failDeletes) throw new Error("delete failed");
          return repository.delete(params);
        },
      };
    };

    const createStrapi = (connection = db) => ({
      log: { error: (...args) => logged.push(args) },
      db: {
        connection,
        getSchemaName: () => orders.getSchemaName(),
        transaction: (callback) => orders.transaction(callback),
        metadata: {
          get: (uid) =>
            uid === ORDER_UID ? orders.metadata.get(uid) : productMetadata,
        },
        query: (uid) =>
          uid === ORDER_UID ? orderRepository() : productRepository(uid),
      },
    });

    const stock = async (compositeId) =>
      (
        await db("products").where("composite_id", compositeId).orderBy("id")
      ).map((row) => Number(row.number_of));

    const orderRows = () => db("orders").orderBy("id");

    const createOrder = async (items, extra = {}) => {
      const data = { name: "Client", order: items, ...extra };
      const result = await orders.query(ORDER_UID).create({ data });
      return { id: result.id, data };
    };

    const updateOrder = (id, data) =>
      orders.query(ORDER_UID).update({ where: { id }, data });

    const orderRow = (id) => db("orders").where({ id }).first();

    const statusOf = async (id) => (await orderRow(id)).status;

    const storedItems = async (id) => JSON.parse((await orderRow(id)).order);

    const isReserved = async (id) =>
      Boolean((await orderRow(id)).stock_reserved);

    const assertRejected = async (promise, code) => {
      const error = await promise.then(
        () => assert.fail("expected a rejection"),
        (reason) => reason
      );
      assert.equal(error.details.code, code);
      return error;
    };

    beforeEach(async () => {
      logged = [];
      failDeletes = false;
      globalThis.strapi = { dirs: { app: { root: tmpdir() } } };
      orders = await Database.init({
        connection: dialect.connection,
        models: Database.transformContentTypes([
          {
            uid: ORDER_UID,
            modelName: "order",
            collectionName: orderSchema.collectionName,
            attributes: {
              ...orderSchema.attributes,
              createdAt: { type: "datetime" },
              updatedAt: { type: "datetime" },
            },
            lifecycles,
          },
        ]),
      });
      db = orders.connection;
      await dialect.prepare?.(db);
      for (const table of [
        "orders",
        "promocodes",
        "products",
        "categories",
        "strapi_database_schema",
      ]) {
        await db.schema.dropTableIfExists(table);
      }
      await orders.schema.syncSchema();
      await db.schema.createTable("categories", (t) => {
        t.integer("id");
        t.string("name");
      });
      await db.schema.createTable("products", (t) => {
        t.integer("id");
        t.string("name");
        t.decimal("price");
        t.integer("discount");
        t.integer("number_of");
        t.string("composite_id");
        t.integer("od_id");
        t.string("locale");
        t.integer("category_id");
      });
      await db.schema.createTable("promocodes", (t) => {
        t.string("name");
        t.integer("discount");
        t.string("date_start");
        t.string("date_end");
        t.integer("min_amount");
        t.integer("number_of_uses");
        t.string("categories");
        t.string("published_at");
      });
      await db("categories").insert([
        { id: 1, name: "tobacco" },
        { id: 2, name: "coal" },
      ]);
      const product = (id, name, locale, rest) => ({
        id,
        name,
        locale,
        price: 100,
        discount: 0,
        number_of: 2,
        category_id: 2,
        ...rest,
      });
      await db("products").insert([
        product(1, "Bamboo", "uk", {
          price: 300,
          discount: 10,
          number_of: 5,
          composite_id: BAMBOO,
          od_id: 10,
          category_id: 1,
        }),
        product(2, "Бамбук", "ru", {
          price: 300,
          discount: 10,
          number_of: 5,
          composite_id: BAMBOO,
          od_id: 10,
          category_id: 1,
        }),
        product(3, "Coal", "uk", { composite_id: COAL, od_id: 20 }),
        product(4, "Уголь", "ru", { composite_id: COAL, od_id: 20 }),
        product(5, "Gone", "uk", {
          price: 50,
          number_of: -3,
          composite_id: GONE,
          od_id: 30,
          category_id: 1,
        }),
        product(6, "Legacy A", "uk", {
          number_of: 4,
          composite_id: LEGACY_A,
          od_id: null,
        }),
        product(7, "Legacy A ru", "ru", {
          number_of: 4,
          composite_id: LEGACY_A,
          od_id: null,
        }),
        product(8, "Legacy B", "uk", {
          number_of: 4,
          composite_id: LEGACY_B,
          od_id: null,
        }),
      ]);
      globalThis.strapi = createStrapi();
    });

    afterEach(() => orders.destroy());
    if (dialect.cleanup) after(() => dialect.cleanup());

    test("sufficient stock decrements every locale row and stores database values", async () => {
      const { data } = await createOrder([
        {
          compositeId: BAMBOO,
          quantity: 2,
          name: "hacked",
          price: 1,
          discount: 99,
          numberOf: 1000,
        },
        { compositeId: COAL, quantity: 1 },
      ]);
      assert.deepEqual(await stock(BAMBOO), [3, 3]);
      assert.deepEqual(await stock(COAL), [1, 1]);
      assert.deepEqual(data.order, [
        {
          id: 1,
          compositeId: BAMBOO,
          odId: 10,
          name: "Bamboo",
          price: 300,
          discount: 10,
          quantity: 2,
        },
        {
          id: 3,
          compositeId: COAL,
          odId: 20,
          name: "Coal",
          price: 100,
          discount: 0,
          quantity: 1,
        },
      ]);
      assert.equal(data.promocode, null);
      assert.equal(data.promocodeDiscount, 0);
    });

    test("ordering exactly the remaining stock leaves zero", async () => {
      await createOrder([{ compositeId: COAL, quantity: 2 }]);
      assert.deepEqual(await stock(COAL), [0, 0]);
    });

    test("insufficient stock rejects, removes the inserted order and changes nothing", async () => {
      const error = await assertRejected(
        createOrder([{ compositeId: COAL, quantity: 3 }]),
        "OUT_OF_STOCK"
      );
      assert.deepEqual(error.details.items, [
        {
          compositeId: COAL,
          odId: 20,
          name: "Coal",
          requested: 3,
          available: 2,
        },
      ]);
      assert.deepEqual(await stock(COAL), [2, 2]);
      assert.deepEqual(await orderRows(), []);
    });

    test("a short item rolls back the rest of a multi-item order", async () => {
      const error = await assertRejected(
        createOrder([
          { compositeId: BAMBOO, quantity: 1 },
          { compositeId: COAL, quantity: 5 },
        ]),
        "OUT_OF_STOCK"
      );
      assert.deepEqual(
        error.details.items.map((item) => item.compositeId),
        [COAL]
      );
      assert.deepEqual(await stock(BAMBOO), [5, 5]);
      assert.deepEqual(await stock(COAL), [2, 2]);
      assert.deepEqual(await orderRows(), []);
    });

    test("every unavailable product is reported together", async () => {
      const error = await assertRejected(
        createOrder([
          { compositeId: BAMBOO, quantity: 9 },
          { compositeId: COAL, quantity: 5 },
        ]),
        "OUT_OF_STOCK"
      );
      assert.deepEqual(
        error.details.items.map((item) => item.compositeId),
        [BAMBOO, COAL]
      );
    });

    test("a missing product and a short product are reported together", async () => {
      const error = await assertRejected(
        createOrder([
          { compositeId: COAL, quantity: 3 },
          { compositeId: "unknown", quantity: 1 },
          { compositeId: BAMBOO, quantity: 1 },
        ]),
        "OUT_OF_STOCK"
      );
      assert.deepEqual(error.details.items, [
        {
          compositeId: COAL,
          odId: 20,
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
      assert.deepEqual(await stock(COAL), [2, 2]);
      assert.deepEqual(await stock(BAMBOO), [5, 5]);
      assert.deepEqual(await orderRows(), []);
    });

    test("negative or unknown products cannot be ordered and stay untouched", async () => {
      await assertRejected(
        createOrder([{ compositeId: GONE, quantity: 1 }]),
        "OUT_OF_STOCK"
      );
      await assertRejected(
        createOrder([{ compositeId: "unknown", quantity: 1 }]),
        "OUT_OF_STOCK"
      );
      assert.deepEqual(await stock(GONE), [-3]);
    });

    test("concurrent orders never oversell and leave no orphan orders", async () => {
      const results = await Promise.allSettled(
        Array.from({ length: 4 }, () =>
          createOrder([{ compositeId: BAMBOO, quantity: 2 }])
        )
      );
      assert.equal(results.filter((r) => r.status === "fulfilled").length, 2);
      assert.deepEqual(await stock(BAMBOO), [1, 1]);
      assert.equal((await orderRows()).length, 2);
    });

    test("concurrent multi-item orders in opposite order do not deadlock", async () => {
      const results = await Promise.allSettled(
        Array.from({ length: 10 }, (_, index) =>
          createOrder(
            index % 2
              ? [
                  { compositeId: BAMBOO, quantity: 1 },
                  { compositeId: COAL, quantity: 1 },
                ]
              : [
                  { compositeId: COAL, quantity: 1 },
                  { compositeId: BAMBOO, quantity: 1 },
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
      assert.deepEqual(await stock(COAL), [0, 0]);
      assert.deepEqual(await stock(BAMBOO), [3, 3]);
    });

    test("duplicate lines for one product are summed before the stock check", async () => {
      await assertRejected(
        createOrder([
          { compositeId: COAL, quantity: 1 },
          { compositeId: COAL, quantity: 2 },
        ]),
        "OUT_OF_STOCK"
      );
      assert.deepEqual(await stock(COAL), [2, 2]);
    });

    test("an odId reference resolves to the same product as its compositeId", async () => {
      const { data } = await createOrder([
        { odId: "10", quantity: 1 },
        { compositeId: BAMBOO, quantity: 1 },
      ]);
      assert.equal(data.order.length, 1);
      assert.equal(data.order[0].quantity, 2);
      assert.deepEqual(await stock(BAMBOO), [3, 3]);
    });

    test("malformed items and oversized orders are rejected without touching stock", async () => {
      const invalid = [
        undefined,
        [],
        "x",
        [{ compositeId: BAMBOO, quantity: 0 }],
        [{ compositeId: BAMBOO, quantity: -1 }],
        [{ compositeId: BAMBOO, quantity: 1.5 }],
        [{ compositeId: BAMBOO, quantity: "1" }],
        [{ compositeId: BAMBOO, quantity: 21 }],
        [{ quantity: 1 }],
        [{ odId: "abc", quantity: 1 }],
        [{ compositeId: "", quantity: 1 }],
        [{ compositeId: 5, quantity: 1 }],
        Array.from({ length: 21 }, () => ({
          compositeId: BAMBOO,
          quantity: 1,
        })),
      ];
      for (const order of invalid) {
        await assertRejected(createOrder(order), "INVALID_ORDER");
      }
      await assertRejected(
        createOrder([
          { compositeId: BAMBOO, quantity: 15 },
          { compositeId: BAMBOO, quantity: 15 },
        ]),
        "INVALID_ORDER"
      );
      assert.deepEqual(await stock(BAMBOO), [5, 5]);
      assert.deepEqual(await orderRows(), []);
    });

    test("twenty lines of twenty units are accepted as the upper bound", async () => {
      const extra = Array.from(
        { length: 16 },
        (_, index) => `bulk-${String(index).padStart(2, "0")}`
      );
      await db("products").insert(
        extra.map((compositeId, index) => ({
          id: 100 + index,
          name: compositeId,
          locale: "uk",
          price: 100,
          discount: 0,
          category_id: 2,
          composite_id: compositeId,
          od_id: 100 + index,
        }))
      );
      await db("products").update({ number_of: 100 });
      const ids = [BAMBOO, COAL, LEGACY_A, LEGACY_B, ...extra];
      assert.equal(ids.length, 20);
      const { data } = await createOrder(
        ids.map((compositeId) => ({ compositeId, quantity: 20 }))
      );
      assert.equal(data.order.length, 20);
      assert.ok(data.order.every((item) => item.quantity === 20));
      for (const compositeId of ids) {
        const rows = await stock(compositeId);
        assert.ok(rows.length > 0);
        assert.deepEqual(
          rows,
          rows.map(() => 80),
          compositeId
        );
      }
    });

    test("products without an odId can be ordered, reserved and restocked by compositeId", async () => {
      const { id, data } = await createOrder([
        { compositeId: LEGACY_A, quantity: 3 },
      ]);
      assert.equal(data.order[0].odId, null);
      assert.deepEqual(await stock(LEGACY_A), [1, 1]);
      assert.deepEqual(await stock(LEGACY_B), [4]);
      await updateOrder(id, { status: CANCELLED });
      assert.deepEqual(await stock(LEGACY_A), [4, 4]);
      assert.deepEqual(await stock(LEGACY_B), [4]);
    });

    test("a short product without an odId is rejected without touching others", async () => {
      await assertRejected(
        createOrder([{ compositeId: LEGACY_A, quantity: 5 }]),
        "OUT_OF_STOCK"
      );
      assert.deepEqual(await stock(LEGACY_A), [4, 4]);
      assert.deepEqual(await stock(LEGACY_B), [4]);
    });

    test("invalid contact fields are rejected before anything is reserved", async () => {
      const items = [{ compositeId: BAMBOO, quantity: 1 }];
      for (const extra of [
        { name: "x".repeat(256) },
        { name: 5 },
        { phoneNumber: "1".repeat(256) },
        { address: "a".repeat(1001) },
        { department: {} },
        { idempotencyKey: "k".repeat(256) },
      ]) {
        await assertRejected(createOrder(items, extra), "INVALID_ORDER");
      }
      assert.deepEqual(await stock(BAMBOO), [5, 5]);
      assert.deepEqual(await orderRows(), []);
    });

    test("a failed insert never reserves stock, including a repeated idempotency key", async () => {
      const items = [{ compositeId: BAMBOO, quantity: 1 }];
      await createOrder(items, { idempotencyKey: "same-key" });
      await assert.rejects(
        createOrder(items, { idempotencyKey: "same-key" }),
        /unique/i
      );
      assert.deepEqual(await stock(BAMBOO), [4, 4]);
      assert.equal((await orderRows()).length, 1);
    });

    test("concurrent creates with one idempotency key produce one order and reserve once", async () => {
      const items = [{ compositeId: BAMBOO, quantity: 1 }];
      const results = await Promise.allSettled(
        Array.from({ length: 6 }, () =>
          createOrder(items, { idempotencyKey: "same-key" })
        )
      );
      assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
      assert.deepEqual(await stock(BAMBOO), [4, 4]);
      assert.equal((await orderRows()).length, 1);
    });

    test("orders without an idempotency key can coexist", async () => {
      const items = [{ compositeId: BAMBOO, quantity: 1 }];
      await createOrder(items);
      await createOrder(items);
      await db("orders").insert({ status: PROCESSING });
      assert.equal((await orderRows()).length, 3);
    });

    test("an order created as cancelled does not reserve stock", async () => {
      const { id } = await createOrder([{ compositeId: COAL, quantity: 1 }], {
        status: CANCELLED,
      });
      assert.deepEqual(await stock(COAL), [2, 2]);
      await updateOrder(id, { status: PROCESSING });
      assert.deepEqual(await stock(COAL), [1, 1]);
    });

    test("a failed compensating delete is logged with the order id and the original error is kept", async () => {
      failDeletes = true;
      await assertRejected(
        createOrder([{ compositeId: COAL, quantity: 3 }]),
        "OUT_OF_STOCK"
      );
      assert.match(logged[0][0], /Order 1 was created without reserved stock/);
    });

    const insertPromocode = (overrides = {}) =>
      db("promocodes").insert({
        name: "SALE",
        discount: 20,
        date_start: "2020-01-01T00:00:00.000Z",
        date_end: "2999-01-01T00:00:00.000Z",
        min_amount: 100,
        number_of_uses: 5,
        categories: JSON.stringify(["tobacco"]),
        published_at: "2024-01-01",
        ...overrides,
      });

    test("a valid promocode discounts only its categories", async () => {
      await insertPromocode();
      const { data } = await createOrder(
        [
          { compositeId: BAMBOO, quantity: 1 },
          { compositeId: COAL, quantity: 1 },
        ],
        { promocode: "SALE" }
      );
      assert.deepEqual(
        data.order.map((item) => item.discount),
        [20, 0]
      );
      assert.equal(data.promocode, "SALE");
      assert.equal(data.promocodeDiscount, 20);
    });

    test("invalid promocodes reject the order and leave stock alone", async () => {
      await insertPromocode({
        name: "OLD",
        date_end: "2020-02-01T00:00:00.000Z",
      });
      await insertPromocode({ name: "USED", number_of_uses: 0 });
      await insertPromocode({ name: "BIG", min_amount: 100000 });
      await insertPromocode({ name: "DRAFT", published_at: null });
      for (const promocode of ["OLD", "USED", "BIG", "DRAFT", "MISSING", 5]) {
        await assertRejected(
          createOrder([{ compositeId: BAMBOO, quantity: 1 }], { promocode }),
          "PROMOCODE_INVALID"
        );
      }
      assert.deepEqual(await stock(BAMBOO), [5, 5]);
    });

    test("cancelling restocks once even if saved again", async () => {
      const { id } = await createOrder([{ compositeId: BAMBOO, quantity: 2 }]);
      assert.deepEqual(await stock(BAMBOO), [3, 3]);
      await updateOrder(id, { status: CANCELLED });
      assert.deepEqual(await stock(BAMBOO), [5, 5]);
      await updateOrder(id, { status: CANCELLED });
      assert.deepEqual(await stock(BAMBOO), [5, 5]);
    });

    test("cancel, un-cancel and cancel again keeps stock symmetric", async () => {
      const { id } = await createOrder([{ compositeId: BAMBOO, quantity: 2 }]);
      await updateOrder(id, { status: CANCELLED });
      assert.deepEqual(await stock(BAMBOO), [5, 5]);
      await updateOrder(id, { status: PROCESSING });
      assert.deepEqual(await stock(BAMBOO), [3, 3]);
      await updateOrder(id, { status: CANCELLED });
      assert.deepEqual(await stock(BAMBOO), [5, 5]);
      await updateOrder(id, { status: "Виконано" });
      assert.deepEqual(await stock(BAMBOO), [3, 3]);
    });

    test("un-cancelling without enough stock is rejected and the order stays cancelled", async () => {
      const { id } = await createOrder([{ compositeId: COAL, quantity: 2 }]);
      await updateOrder(id, { status: CANCELLED });
      await createOrder([{ compositeId: COAL, quantity: 2 }]);
      const error = await assertRejected(
        updateOrder(id, { status: PROCESSING }),
        "OUT_OF_STOCK"
      );
      assert.match(error.message, /Cannot restore the order/);
      assert.match(error.message, /Coal/);
      assert.equal(await statusOf(id), CANCELLED);
      assert.deepEqual(await stock(COAL), [0, 0]);
    });

    test("concurrent cancel saves restock once", async () => {
      const { id } = await createOrder([{ compositeId: BAMBOO, quantity: 2 }]);
      await Promise.all([
        updateOrder(id, { status: CANCELLED }),
        updateOrder(id, { status: CANCELLED }),
        updateOrder(id, { status: CANCELLED }),
      ]);
      assert.deepEqual(await stock(BAMBOO), [5, 5]);
    });

    test("concurrent un-cancel saves reserve once", async () => {
      const { id } = await createOrder([{ compositeId: BAMBOO, quantity: 2 }]);
      await updateOrder(id, { status: CANCELLED });
      await Promise.all([
        updateOrder(id, { status: PROCESSING }),
        updateOrder(id, { status: PROCESSING }),
        updateOrder(id, { status: PROCESSING }),
      ]);
      assert.deepEqual(await stock(BAMBOO), [3, 3]);
    });

    test("other status changes and partial updates do not touch stock", async () => {
      const { id } = await createOrder([{ compositeId: BAMBOO, quantity: 2 }]);
      await updateOrder(id, { status: "Виконано" });
      await updateOrder(id, { name: "Renamed" });
      await updateOrder(id, { status: PROCESSING });
      assert.deepEqual(await stock(BAMBOO), [3, 3]);
    });

    test("a failed restock aborts the status change", async () => {
      const { id } = await createOrder([{ compositeId: BAMBOO, quantity: 2 }]);
      const broken = {
        ...db,
        transaction: () => Promise.reject(new Error("connection lost")),
      };
      globalThis.strapi = createStrapi(broken);
      await assert.rejects(
        updateOrder(id, { status: CANCELLED }),
        /connection lost/
      );
      assert.equal(await statusOf(id), PROCESSING);
      assert.deepEqual(await stock(BAMBOO), [3, 3]);
    });

    test("orders stored before compositeId existed are restocked by odId", async () => {
      await db("orders").insert({
        id: 50,
        status: PROCESSING,
        order: JSON.stringify([
          { id: 1, odId: 10, name: "Bamboo", quantity: 2 },
          { id: 6, odId: null, quantity: 1 },
        ]),
      });
      await updateOrder(50, { status: CANCELLED });
      assert.deepEqual(await stock(BAMBOO), [7, 7]);
      assert.deepEqual(await stock(LEGACY_A), [4, 4]);
      assert.deepEqual(await stock(LEGACY_B), [4]);
    });

    test("the status is written under the lock and removed from the outgoing data", async () => {
      const { id } = await createOrder([{ compositeId: BAMBOO, quantity: 2 }]);
      const data = { status: CANCELLED, name: "Renamed" };
      await lifecycles.beforeUpdate({ params: { where: { id }, data } });
      assert.equal("status" in data, false);
      assert.equal(data.name, "Renamed");
      assert.equal(await statusOf(id), CANCELLED);
      assert.deepEqual(await stock(BAMBOO), [5, 5]);
    });

    test("racing status saves always leave stock matching the final status", async () => {
      for (let round = 0; round < 8; round += 1) {
        const { id } = await createOrder([{ compositeId: COAL, quantity: 1 }]);
        await Promise.all([
          updateOrder(id, { status: CANCELLED }),
          updateOrder(id, { status: DONE }),
          updateOrder(id, { status: PROCESSING }),
        ]);
        const cancelled = (await statusOf(id)) === CANCELLED;
        assert.equal(await isReserved(id), !cancelled);
        await updateOrder(id, { status: CANCELLED });
        assert.deepEqual(await stock(COAL), [2, 2]);
      }
    });

    test("an odId shared by several products is rejected and compositeId still works", async () => {
      await db("products").insert({
        id: 20,
        name: "Twin",
        locale: "uk",
        price: 100,
        discount: 0,
        number_of: 5,
        category_id: 2,
        composite_id: "10-twin",
        od_id: 10,
      });
      const error = await assertRejected(
        createOrder([{ odId: 10, quantity: 1 }]),
        "INVALID_ORDER"
      );
      assert.match(error.message, /odId 10 matches several products/);
      assert.deepEqual(await stock(BAMBOO), [5, 5]);
      assert.deepEqual(await stock("10-twin"), [5]);
      await createOrder([{ compositeId: "10-twin", quantity: 1 }]);
      assert.deepEqual(await stock("10-twin"), [4]);
    });

    test("editing the items of an order that is not cancelled is rejected", async () => {
      const { id, data } = await createOrder([
        { compositeId: BAMBOO, quantity: 2 },
      ]);
      const edited = [{ ...data.order[0], quantity: 5 }];
      const error = await assertRejected(
        updateOrder(id, { order: edited }),
        "INVALID_ORDER"
      );
      assert.match(error.message, /Cancel the order and create a new one/);
      await assertRejected(
        updateOrder(id, { order: edited, status: CANCELLED }),
        "INVALID_ORDER"
      );
      await assertRejected(updateOrder(id, { order: [] }), "INVALID_ORDER");
      assert.equal(await statusOf(id), PROCESSING);
      assert.deepEqual(await stock(BAMBOO), [3, 3]);
    });

    test("saving an order with unchanged items is accepted whatever the representation", async () => {
      const { id, data } = await createOrder([
        { compositeId: BAMBOO, quantity: 2 },
      ]);
      await updateOrder(id, { order: data.order, name: "Renamed" });
      await updateOrder(id, { order: JSON.parse(JSON.stringify(data.order)) });
      await updateOrder(id, { order: JSON.stringify(data.order) });
      assert.deepEqual(await stock(BAMBOO), [3, 3]);
      assert.deepEqual(await storedItems(id), data.order);
      await updateOrder(id, { status: CANCELLED });
      assert.deepEqual(await stock(BAMBOO), [5, 5]);
    });

    test("a stringified edit of a cancelled order is stored as a list and restores its stock", async () => {
      const { id, data } = await createOrder([
        { compositeId: BAMBOO, quantity: 2 },
      ]);
      await updateOrder(id, { status: CANCELLED });
      const edited = [{ ...data.order[0], quantity: 1 }];
      await updateOrder(id, { order: JSON.stringify(edited) });
      assert.deepEqual(await storedItems(id), edited);
      await updateOrder(id, { status: PROCESSING });
      assert.deepEqual(await stock(BAMBOO), [4, 4]);
      await updateOrder(id, { status: CANCELLED });
      assert.deepEqual(await stock(BAMBOO), [5, 5]);
    });

    test("item edits of a cancelled order are written under the lock and removed from the outgoing data", async () => {
      const { id, data } = await createOrder([
        { compositeId: BAMBOO, quantity: 2 },
      ]);
      await updateOrder(id, { status: CANCELLED });
      const edited = [{ ...data.order[0], quantity: 1 }];
      const outgoing = { order: edited, name: "Renamed" };
      await lifecycles.beforeUpdate({
        params: { where: { id }, data: outgoing },
      });
      assert.equal("order" in outgoing, false);
      assert.equal(outgoing.name, "Renamed");
      assert.deepEqual(await storedItems(id), edited);
    });

    test("an item edit racing a restore never leaves stock out of step with the stored items", async () => {
      for (let round = 0; round < 8; round += 1) {
        await db("products").update({ number_of: 5 });
        const { id, data } = await createOrder([
          { compositeId: BAMBOO, quantity: 2 },
        ]);
        await updateOrder(id, { status: CANCELLED });
        const [edit, restore] = await Promise.allSettled([
          updateOrder(id, { order: [{ ...data.order[0], quantity: 1 }] }),
          updateOrder(id, { status: PROCESSING }),
        ]);
        assert.equal(restore.status, "fulfilled", restore.reason?.message);
        if (edit.status === "rejected") {
          assert.equal(edit.reason.details?.code, "INVALID_ORDER");
        }
        const [{ quantity }] = await storedItems(id);
        assert.equal(quantity, edit.status === "fulfilled" ? 1 : 2);
        assert.equal(await statusOf(id), PROCESSING);
        assert.equal(await isReserved(id), true);
        assert.deepEqual(await stock(BAMBOO), [5 - quantity, 5 - quantity]);
        await updateOrder(id, { status: CANCELLED });
        assert.deepEqual(await stock(BAMBOO), [5, 5]);
      }
    });

    test("a cancelled order with empty or broken items cannot be restored", async () => {
      const { id, data } = await createOrder([
        { compositeId: BAMBOO, quantity: 2 },
      ]);
      await updateOrder(id, { status: CANCELLED });
      for (const order of [
        [],
        [{ quantity: 1 }],
        [{ compositeId: BAMBOO, quantity: 0 }],
        [data.order[0], { odId: null, quantity: 1 }],
      ]) {
        await updateOrder(id, { order });
        const error = await assertRejected(
          updateOrder(id, { status: PROCESSING }),
          "INVALID_ORDER"
        );
        assert.match(error.message, /items are empty or invalid/);
        assert.equal(await statusOf(id), CANCELLED);
        assert.equal(await isReserved(id), false);
        assert.deepEqual(await stock(BAMBOO), [5, 5]);
      }
      await updateOrder(id, { order: data.order });
      await updateOrder(id, { status: PROCESSING });
      assert.deepEqual(await stock(BAMBOO), [3, 3]);
    });

    test("cancelling after a product's compositeId changed returns its stock by odId", async () => {
      const { id } = await createOrder([{ compositeId: BAMBOO, quantity: 2 }]);
      await db("products")
        .where("composite_id", BAMBOO)
        .update({ composite_id: "10-bamboo-renamed" });
      await updateOrder(id, { status: CANCELLED });
      assert.deepEqual(await stock("10-bamboo-renamed"), [5, 5]);
      assert.equal(await isReserved(id), false);
      assert.deepEqual(logged, []);
      await updateOrder(id, { status: PROCESSING });
      assert.deepEqual(await stock("10-bamboo-renamed"), [3, 3]);
      assert.equal(await isReserved(id), true);
    });

    test("cancelling an order whose product is gone is accepted and logged", async () => {
      const { id } = await createOrder([
        { compositeId: COAL, quantity: 1 },
        { compositeId: BAMBOO, quantity: 1 },
      ]);
      await db("products").where("composite_id", COAL).delete();
      await updateOrder(id, { status: CANCELLED });
      assert.equal(await statusOf(id), CANCELLED);
      assert.equal(await isReserved(id), false);
      assert.deepEqual(await stock(BAMBOO), [5, 5]);
      assert.equal(logged.length, 1);
      assert.match(
        logged[0][0],
        new RegExp(`Order ${id} was cancelled, but no product matches.*Coal`)
      );
    });

    test("an odId reused by another product moves no stock on cancel or restore", async () => {
      const { id } = await createOrder([
        { compositeId: COAL, quantity: 1 },
        { compositeId: BAMBOO, quantity: 1 },
      ]);
      await db("products").where("composite_id", COAL).delete();
      await db("products").insert(
        [
          [21, "Mint", "uk"],
          [22, "Мята", "ru"],
        ].map(([productId, name, locale]) => ({
          id: productId,
          name,
          locale,
          price: 100,
          discount: 0,
          number_of: 5,
          category_id: 2,
          composite_id: "20-mint",
          od_id: 20,
        }))
      );
      await updateOrder(id, { status: CANCELLED });
      assert.equal(await statusOf(id), CANCELLED);
      assert.equal(await isReserved(id), false);
      assert.deepEqual(await stock("20-mint"), [5, 5]);
      assert.deepEqual(await stock(BAMBOO), [5, 5]);
      assert.equal(logged.length, 1);
      assert.match(
        logged[0][0],
        new RegExp(`Order ${id} was cancelled, but no product matches.*Coal`)
      );
      const error = await assertRejected(
        updateOrder(id, { status: PROCESSING }),
        "INVALID_ORDER"
      );
      assert.match(
        error.message,
        /odId 20 now belongs to a product not named "Coal"/
      );
      assert.equal(await statusOf(id), CANCELLED);
      assert.equal(await isReserved(id), false);
      assert.deepEqual(await stock("20-mint"), [5, 5]);
      assert.deepEqual(await stock(BAMBOO), [5, 5]);
    });

    test("a legacy line whose odId matches several products moves no stock", async () => {
      await db("products").insert({
        id: 20,
        name: "Twin",
        locale: "uk",
        price: 100,
        discount: 0,
        number_of: 5,
        category_id: 2,
        composite_id: "10-twin",
        od_id: 10,
      });
      await db("orders").insert([
        {
          id: 71,
          status: CANCELLED,
          stock_reserved: false,
          order: JSON.stringify([{ id: 1, odId: 10, quantity: 1 }]),
        },
        {
          id: 72,
          status: PROCESSING,
          stock_reserved: true,
          order: JSON.stringify([{ id: 1, odId: 10, quantity: 1 }]),
        },
      ]);
      const error = await assertRejected(
        updateOrder(71, { status: PROCESSING }),
        "INVALID_ORDER"
      );
      assert.match(error.message, /odId 10 matches several products/);
      assert.equal(await statusOf(71), CANCELLED);
      assert.equal(await isReserved(71), false);
      await updateOrder(72, { status: CANCELLED });
      assert.equal(await isReserved(72), false);
      assert.match(logged[0][0], /Order 72 was cancelled, but no product/);
      assert.deepEqual(await stock(BAMBOO), [5, 5]);
      assert.deepEqual(await stock("10-twin"), [5]);
    });

    test("a status change with a value the order columns cannot hold moves no stock", async () => {
      const { id } = await createOrder([{ compositeId: BAMBOO, quantity: 2 }]);
      const error = await assertRejected(
        updateOrder(id, { status: CANCELLED, name: "x".repeat(256) }),
        "INVALID_ORDER"
      );
      assert.match(error.message, /"name" is too long/);
      assert.equal(await statusOf(id), PROCESSING);
      assert.deepEqual(await stock(BAMBOO), [3, 3]);
      const promocodeError = await assertRejected(
        updateOrder(id, { status: CANCELLED, promocode: "p".repeat(256) }),
        "INVALID_ORDER"
      );
      assert.match(promocodeError.message, /"promocode" is too long/);
      assert.equal(await statusOf(id), PROCESSING);
      assert.deepEqual(await stock(BAMBOO), [3, 3]);
      await updateOrder(id, { status: CANCELLED, name: "😀".repeat(255) });
      assert.equal(await statusOf(id), CANCELLED);
      assert.deepEqual(await stock(BAMBOO), [5, 5]);
    });

    test("an explicit empty status is rejected and an omitted one is still accepted", async () => {
      const { id, data } = await createOrder([
        { compositeId: BAMBOO, quantity: 2 },
      ]);
      await assertRejected(updateOrder(id, { status: null }), "INVALID_ORDER");
      assert.equal(await statusOf(id), PROCESSING);
      await updateOrder(id, { status: CANCELLED });
      for (const extra of [
        {},
        { order: [{ ...data.order[0], quantity: 1 }] },
      ]) {
        await assertRejected(
          updateOrder(id, { status: null, ...extra }),
          "INVALID_ORDER"
        );
        assert.equal(await statusOf(id), CANCELLED);
        assert.deepEqual(await storedItems(id), data.order);
      }
      await updateOrder(id, { name: "Renamed" });
      assert.equal((await orderRow(id)).name, "Renamed");
      await db("orders").insert({
        id: 73,
        status: null,
        order: JSON.stringify([{ compositeId: COAL, quantity: 1 }]),
      });
      await updateOrder(73, { status: null, name: "Legacy" });
      assert.equal((await orderRow(73)).name, "Legacy");
      assert.deepEqual(await stock(BAMBOO), [5, 5]);
    });

    test("an item edit of a cancelled order that is not a list is rejected", async () => {
      const { id, data } = await createOrder([
        { compositeId: BAMBOO, quantity: 2 },
      ]);
      await updateOrder(id, { status: CANCELLED });
      for (const order of ["not json", { compositeId: BAMBOO }, null]) {
        await assertRejected(updateOrder(id, { order }), "INVALID_ORDER");
      }
      assert.deepEqual(await storedItems(id), data.order);
    });

    test("a cancelled legacy order with odId-only items can be restored", async () => {
      await db("orders").insert({
        id: 70,
        status: CANCELLED,
        stock_reserved: false,
        order: JSON.stringify([
          { id: 2, odId: 10, name: "Бамбук", quantity: 2 },
        ]),
      });
      await updateOrder(70, { status: PROCESSING });
      assert.deepEqual(await stock(BAMBOO), [3, 3]);
      assert.equal(await isReserved(70), true);
    });

    test("the items of a cancelled order can be edited while it stays cancelled", async () => {
      const { id, data } = await createOrder([
        { compositeId: BAMBOO, quantity: 2 },
      ]);
      await updateOrder(id, { status: CANCELLED });
      const edited = [{ ...data.order[0], quantity: 1 }];
      await updateOrder(id, { order: edited, status: CANCELLED });
      await updateOrder(id, { order: edited });
      assert.deepEqual(await stock(BAMBOO), [5, 5]);
      await assertRejected(
        updateOrder(id, {
          order: [{ ...edited[0], quantity: 3 }],
          status: DONE,
        }),
        "INVALID_ORDER"
      );
      assert.equal(await statusOf(id), CANCELLED);
    });

    test("the reserved flag follows the reservation and cannot be written by clients", async () => {
      const { id } = await createOrder([{ compositeId: COAL, quantity: 1 }], {
        stockReserved: true,
      });
      assert.equal(await isReserved(id), true);
      assert.deepEqual(await stock(COAL), [1, 1]);
      await updateOrder(id, { stockReserved: false });
      assert.equal(await isReserved(id), true);
      await updateOrder(id, { status: CANCELLED });
      assert.equal(await isReserved(id), false);
      assert.deepEqual(await stock(COAL), [2, 2]);
      await updateOrder(id, { status: PROCESSING });
      assert.equal(await isReserved(id), true);
      assert.deepEqual(await stock(COAL), [1, 1]);
    });

    test("an order created as cancelled is not reserved and un-cancelling reserves it", async () => {
      const { id } = await createOrder([{ compositeId: COAL, quantity: 1 }], {
        status: CANCELLED,
      });
      assert.equal(await isReserved(id), false);
      await updateOrder(id, { status: DONE });
      assert.equal(await isReserved(id), true);
      assert.deepEqual(await stock(COAL), [1, 1]);
    });

    test("cancelling an order that never reserved stock does not restock it", async () => {
      await db("orders").insert({
        id: 60,
        status: PROCESSING,
        stock_reserved: false,
        order: JSON.stringify([{ compositeId: COAL, quantity: 1 }]),
      });
      await updateOrder(60, { status: CANCELLED });
      assert.deepEqual(await stock(COAL), [2, 2]);
      assert.equal(await isReserved(60), false);
    });

    test("orders stored before the reserved flag existed follow their status", async () => {
      await db("orders").insert([
        {
          id: 61,
          status: PROCESSING,
          order: JSON.stringify([{ compositeId: COAL, quantity: 1 }]),
        },
        {
          id: 62,
          status: CANCELLED,
          order: JSON.stringify([{ compositeId: COAL, quantity: 1 }]),
        },
      ]);
      await updateOrder(61, { status: CANCELLED });
      assert.deepEqual(await stock(COAL), [3, 3]);
      await updateOrder(62, { status: PROCESSING });
      assert.deepEqual(await stock(COAL), [2, 2]);
      assert.equal(await isReserved(61), false);
      assert.equal(await isReserved(62), true);
    });

    test("marking an order notified sets the timestamp once and touches nothing else", async () => {
      const { id } = await createOrder([{ compositeId: BAMBOO, quantity: 2 }]);
      const before = await orderRow(id);
      const stockBefore = await stock(BAMBOO);
      let hooks = 0;
      const original = lifecycles.beforeUpdate;
      lifecycles.beforeUpdate = async (event) => {
        hooks += 1;
        return original(event);
      };
      try {
        assert.deepEqual(await markOrderNotified(strapi, id), {
          found: true,
          marked: true,
        });
        const first = await orderRow(id);
        assert.notEqual(first.notified_at, null);
        assert.deepEqual(await markOrderNotified(strapi, id), {
          found: true,
          marked: false,
        });
        assert.equal(
          String((await orderRow(id)).notified_at),
          String(first.notified_at)
        );
      } finally {
        lifecycles.beforeUpdate = original;
      }
      const after = await orderRow(id);
      assert.equal(hooks, 0);
      assert.equal(before.notified_at, null);
      assert.equal(after.status, before.status);
      assert.equal(after.order, before.order);
      assert.equal(Boolean(after.stock_reserved), true);
      assert.deepEqual(await stock(BAMBOO), stockBefore);
    });

    test("marking a cancelled order notified does not move stock or status", async () => {
      const { id } = await createOrder([{ compositeId: COAL, quantity: 1 }]);
      await updateOrder(id, { status: CANCELLED });
      assert.deepEqual(await stock(COAL), [2, 2]);
      await markOrderNotified(strapi, id);
      assert.equal(await statusOf(id), CANCELLED);
      assert.equal(await isReserved(id), false);
      assert.deepEqual(await stock(COAL), [2, 2]);
    });

    test("marking an unknown order reports that it was not found", async () => {
      assert.deepEqual(await markOrderNotified(strapi, 9999), {
        found: false,
        marked: false,
      });
    });

    test("the notify action validates the id and answers with the marked state", async () => {
      const { id } = await createOrder([{ compositeId: COAL, quantity: 1 }]);
      const controller = createOrderController({
        strapi: {
          ...strapi,
          contentType: () => ({
            uid: ORDER_UID,
            modelName: "order",
            kind: "collectionType",
            info: { singularName: "order" },
          }),
          service: () => ({}),
        },
      });
      const ctx = (idParam) => ({
        params: { id: idParam },
        badRequest: (message) => ({ status: 400, message }),
        notFound: (message) => ({ status: 404, message }),
      });
      assert.equal((await controller.markNotified(ctx("abc"))).status, 400);
      assert.equal((await controller.markNotified(ctx("0"))).status, 400);
      assert.equal((await controller.markNotified(ctx("9999"))).status, 404);
      assert.deepEqual(await controller.markNotified(ctx(String(id))), {
        data: { id, marked: true },
      });
      assert.deepEqual(await controller.markNotified(ctx(String(id))), {
        data: { id, marked: false },
      });
    });

    test("only one sender can claim a notification until the claim expires", async () => {
      const { id } = await createOrder([{ compositeId: COAL, quantity: 1 }]);
      const now = new Date("2026-01-02T03:04:05.000Z");
      assert.deepEqual(await claimOrderNotification(strapi, id, now), {
        found: true,
        claimed: true,
        notified: false,
      });
      const later = new Date(now.getTime() + NOTIFY_CLAIM_TTL_MS - 1000);
      assert.deepEqual(await claimOrderNotification(strapi, id, later), {
        found: true,
        claimed: false,
        notified: false,
      });
      const expired = new Date(now.getTime() + NOTIFY_CLAIM_TTL_MS + 1000);
      assert.equal(
        (await claimOrderNotification(strapi, id, expired)).claimed,
        true
      );
    });

    test("concurrent claims of one order are granted once", async () => {
      const { id } = await createOrder([{ compositeId: COAL, quantity: 1 }]);
      const results = await Promise.all(
        Array.from({ length: 6 }, () => claimOrderNotification(strapi, id))
      );
      assert.equal(results.filter((result) => result.claimed).length, 1);
    });

    test("a notified, unreserved or unknown order cannot be claimed", async () => {
      const notified = await createOrder([{ compositeId: COAL, quantity: 1 }]);
      await markOrderNotified(strapi, notified.id);
      assert.deepEqual(await claimOrderNotification(strapi, notified.id), {
        found: true,
        claimed: false,
        notified: true,
      });
      const cancelled = await createOrder([
        { compositeId: BAMBOO, quantity: 1 },
      ]);
      await updateOrder(cancelled.id, { status: CANCELLED });
      assert.equal(
        (await claimOrderNotification(strapi, cancelled.id)).claimed,
        false
      );
      assert.deepEqual(await claimOrderNotification(strapi, 9999), {
        found: false,
        claimed: false,
        notified: false,
      });
    });

    test("claiming a notification touches neither stock, status nor update hooks", async () => {
      const { id } = await createOrder([{ compositeId: BAMBOO, quantity: 2 }]);
      const before = await orderRow(id);
      let hooks = 0;
      const original = lifecycles.beforeUpdate;
      lifecycles.beforeUpdate = async (event) => {
        hooks += 1;
        return original(event);
      };
      try {
        await claimOrderNotification(strapi, id);
      } finally {
        lifecycles.beforeUpdate = original;
      }
      const after = await orderRow(id);
      assert.equal(hooks, 0);
      assert.notEqual(after.notify_claimed_at, null);
      assert.equal(after.notified_at, null);
      assert.equal(after.status, before.status);
      assert.equal(after.order, before.order);
      assert.deepEqual(await stock(BAMBOO), [3, 3]);
    });

    test("the claim action validates the id and answers with the claim state", async () => {
      const { id } = await createOrder([{ compositeId: COAL, quantity: 1 }]);
      const controller = createOrderController({
        strapi: {
          ...strapi,
          contentType: () => ({
            uid: ORDER_UID,
            modelName: "order",
            kind: "collectionType",
            info: { singularName: "order" },
          }),
          service: () => ({}),
        },
      });
      const ctx = (idParam) => ({
        params: { id: idParam },
        badRequest: (message) => ({ status: 400, message }),
        notFound: (message, details) => ({ status: 404, message, details }),
      });
      assert.equal((await controller.claimNotification(ctx("x"))).status, 400);
      assert.deepEqual(await controller.claimNotification(ctx("9999")), {
        status: 404,
        message: "Order not found",
        details: { code: "ORDER_NOT_FOUND" },
      });
      assert.deepEqual(await controller.claimNotification(ctx(String(id))), {
        data: { id, claimed: true, notified: false },
      });
      assert.deepEqual(await controller.claimNotification(ctx(String(id))), {
        data: { id, claimed: false, notified: false },
      });
    });

    test("new orders start without a notification timestamp and keep the last name", async () => {
      const { id } = await createOrder([{ compositeId: COAL, quantity: 1 }], {
        lastName: "Petrenko",
      });
      const row = await orderRow(id);
      assert.equal(row.notified_at, null);
      assert.equal(row.notify_claimed_at, null);
      assert.equal(row.last_name, "Petrenko");
    });

    test("an oversized last name is rejected before anything is reserved", async () => {
      await assertRejected(
        createOrder([{ compositeId: COAL, quantity: 1 }], {
          lastName: "x".repeat(256),
        }),
        "INVALID_ORDER"
      );
      assert.deepEqual(await stock(COAL), [2, 2]);
    });

    const timeOf = async (id, column) => {
      const value = (await orderRow(id))[column];
      return value === null ? null : new Date(value).getTime();
    };

    test("an admin save cannot clear the notification timestamps from a stale form", async () => {
      const { id } = await createOrder([{ compositeId: COAL, quantity: 1 }]);
      await claimOrderNotification(strapi, id);
      await markOrderNotified(strapi, id);
      const notifiedAt = await timeOf(id, "notified_at");
      const claimedAt = await timeOf(id, "notify_claimed_at");
      assert.notEqual(notifiedAt, null);
      await updateOrder(id, {
        address: "New address",
        notifiedAt: null,
        notifyClaimedAt: null,
      });
      assert.equal((await orderRow(id)).address, "New address");
      assert.equal(await timeOf(id, "notified_at"), notifiedAt);
      assert.equal(await timeOf(id, "notify_claimed_at"), claimedAt);
      assert.equal((await claimOrderNotification(strapi, id)).notified, true);
    });

    test("an operator can still silence a stuck order by setting notifiedAt by hand", async () => {
      const { id } = await createOrder([{ compositeId: COAL, quantity: 1 }]);
      const handSet = new Date("2026-03-04T05:06:07.000Z");
      await updateOrder(id, {
        notifiedAt: handSet,
        notifyClaimedAt: handSet,
      });
      assert.equal(await timeOf(id, "notified_at"), handSet.getTime());
      assert.equal(await timeOf(id, "notify_claimed_at"), null);
      assert.deepEqual(await claimOrderNotification(strapi, id), {
        found: true,
        claimed: false,
        notified: true,
      });
    });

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

    test("a reservation that takes too long is rolled back and one in time is kept", async () => {
      assert.equal(RESERVATION_MAX_AGE_MS, 90 * 1000);
      await withReservationTaking(RESERVATION_MAX_AGE_MS + 5000, () =>
        assertRejected(
          createOrder([{ compositeId: COAL, quantity: 1 }]),
          "STOCK_BUSY"
        )
      );
      assert.equal((await orderRows()).length, 0);
      assert.deepEqual(await stock(COAL), [2, 2]);
      const { id } = await withReservationTaking(
        RESERVATION_MAX_AGE_MS - 30000,
        () => createOrder([{ compositeId: COAL, quantity: 1 }])
      );
      assert.equal(await isReserved(id), true);
      assert.deepEqual(await stock(COAL), [1, 1]);
    });

    test("the reservation time limit does not depend on the stored creation time", async () => {
      const hourAgo = new Date(Date.now() - 3600 * 1000);
      const { id } = await createOrder([{ compositeId: COAL, quantity: 1 }], {
        createdAt: hourAgo,
      });
      assert.equal(await isReserved(id), true);
      assert.deepEqual(await stock(COAL), [1, 1]);
    });

    test("an admin restore is not limited by the reservation time", async () => {
      const { id } = await createOrder([{ compositeId: COAL, quantity: 1 }]);
      await updateOrder(id, { status: CANCELLED });
      await withReservationTaking(30 * 24 * 3600 * 1000, () =>
        updateOrder(id, { status: PROCESSING })
      );
      assert.equal(await isReserved(id), true);
      assert.deepEqual(await stock(COAL), [1, 1]);
    });

    test("lock timeouts, cancelled statements and deadlocks reject the order as busy", async () => {
      for (const code of ["55P03", "57014", "40P01"]) {
        const lockError = Object.assign(new Error("busy"), { code });
        globalThis.strapi = createStrapi({
          ...db,
          transaction: () => Promise.reject(lockError),
        });
        await assertRejected(
          createOrder([{ compositeId: COAL, quantity: 1 }]),
          "STOCK_BUSY"
        );
        assert.equal((await orderRows()).length, 0, code);
        assert.deepEqual(await stock(COAL), [2, 2]);
      }
    });

    const withLockBudget = async (budgetMs, action) => {
      const original = LOCK_WAIT.budgetMs;
      LOCK_WAIT.budgetMs = budgetMs;
      try {
        return await action();
      } finally {
        LOCK_WAIT.budgetMs = original;
      }
    };

    const holdProductLocks = async (...compositeIds) => {
      const holder = await db.transaction();
      await holder("products")
        .whereIn("composite_id", compositeIds)
        .forUpdate()
        .select("id");
      return holder;
    };

    const holdRows = async (ids) => {
      const holder = await db.transaction();
      await holder("products").whereIn("id", ids).forUpdate().select("id");
      return holder;
    };

    const backendPid = async (trx) =>
      (await trx.raw("select pg_backend_pid() as pid")).rows[0].pid;

    const firstLockBlockers = async () => {
      const deadline = Date.now() + 200;
      while (Date.now() < deadline) {
        const { rows } = await db.raw(
          "select pg_blocking_pids(pid) as blockers from pg_stat_activity where wait_event_type = 'Lock'"
        );
        if (rows.length) return rows[0].blockers;
        await new Promise((done) => setTimeout(done, 5));
      }
      return [];
    };

    const releaseAfter = (holder, ms) =>
      new Promise((done) => setTimeout(done, ms)).then(() => holder.rollback());

    test(
      "a create blocked by a held product lock gives up within one budget for all items",
      { skip: dialect.name !== "postgres" },
      async () => {
        const first = await holdProductLocks(BAMBOO);
        const second = await holdProductLocks(COAL);
        const released = releaseAfter(first, 250);
        try {
          const started = Date.now();
          await withLockBudget(400, () =>
            assertRejected(
              createOrder([
                { compositeId: COAL, quantity: 1 },
                { compositeId: BAMBOO, quantity: 1 },
              ]),
              "STOCK_BUSY"
            )
          );
          const elapsed = Date.now() - started;
          assert.ok(elapsed >= 350 && elapsed < 600, `${elapsed} ms`);
        } finally {
          await released;
          await second.rollback();
        }
        assert.equal((await orderRows()).length, 0);
        assert.deepEqual(await stock(COAL), [2, 2]);
        assert.deepEqual(await stock(BAMBOO), [5, 5]);
        await createOrder([{ compositeId: COAL, quantity: 1 }]);
        assert.deepEqual(await stock(COAL), [1, 1]);
      }
    );

    test(
      "waits on several locale rows of one product share the same budget",
      { skip: dialect.name !== "postgres" },
      async () => {
        // Rewriting row 3 puts it after row 4 in a sequential scan.
        await db("products").where("id", 3).update({ number_of: 2 });
        const first = await holdRows([3]);
        const second = await holdRows([4]);
        const firstPid = await backendPid(first);
        const released = releaseAfter(first, 250);
        try {
          const started = Date.now();
          const [blockers] = await withLockBudget(400, () =>
            Promise.all([
              firstLockBlockers(),
              assertRejected(
                createOrder([{ compositeId: COAL, quantity: 1 }]),
                "STOCK_BUSY"
              ),
            ])
          );
          assert.deepEqual(blockers, [firstPid]);
          const elapsed = Date.now() - started;
          assert.ok(elapsed >= 350 && elapsed < 600, `${elapsed} ms`);
        } finally {
          await released;
          await second.rollback();
        }
        assert.equal((await orderRows()).length, 0);
        assert.deepEqual(await stock(COAL), [2, 2]);
        await createOrder([{ compositeId: COAL, quantity: 1 }]);
        assert.deepEqual(await stock(COAL), [1, 1]);
      }
    );

    test(
      "a line found by odId only waits for what is left of the lock budget",
      { skip: dialect.name !== "postgres" },
      async () => {
        const line = {
          compositeId: BAMBOO,
          odId: 10,
          name: "Bamboo",
          quantity: 1,
        };
        await db("orders").insert(
          [
            { id: 80, status: PROCESSING, stock_reserved: true },
            { id: 81, status: CANCELLED, stock_reserved: false },
          ].map((row) => ({ ...row, order: JSON.stringify([line]) }))
        );
        await db("products").insert({
          id: 23,
          name: "Bamboo",
          locale: "uk",
          price: 300,
          discount: 0,
          number_of: 5,
          category_id: 1,
          composite_id: "10-bamboo-new",
          od_id: 10,
        });
        for (const [orderId, status] of [
          [80, CANCELLED],
          [81, PROCESSING],
        ]) {
          const renaming = await db.transaction();
          await renaming("products")
            .where("composite_id", BAMBOO)
            .update({ composite_id: "10-bamboo-old", od_id: 99 });
          const holder = await holdRows([23]);
          const renamed = new Promise((done) => setTimeout(done, 250)).then(
            () => renaming.commit()
          );
          try {
            const started = Date.now();
            await withLockBudget(400, () =>
              assertRejected(updateOrder(orderId, { status }), "STOCK_BUSY")
            );
            const elapsed = Date.now() - started;
            assert.ok(elapsed >= 350 && elapsed < 600, `${elapsed} ms`);
          } finally {
            await renamed;
            await holder.rollback();
          }
          assert.notEqual(await statusOf(orderId), status);
          assert.deepEqual(await stock("10-bamboo-new"), [5]);
          await db("products")
            .where("composite_id", "10-bamboo-old")
            .update({ composite_id: BAMBOO, od_id: 10 });
        }
      }
    );

    test(
      "a cancel blocked by a held product lock is rejected and changes nothing",
      { skip: dialect.name !== "postgres" },
      async () => {
        const { id } = await createOrder([{ compositeId: COAL, quantity: 1 }]);
        const holder = await holdProductLocks(COAL);
        try {
          await withLockBudget(300, () =>
            assertRejected(updateOrder(id, { status: CANCELLED }), "STOCK_BUSY")
          );
        } finally {
          await holder.rollback();
        }
        assert.equal(await statusOf(id), PROCESSING);
        assert.equal(await isReserved(id), true);
        assert.deepEqual(await stock(COAL), [1, 1]);
      }
    );

    test(
      "the reservation transaction caps lock waits at twenty seconds",
      { skip: dialect.name !== "postgres" },
      async () => {
        let seen;
        let statementSeen;
        const connection = {
          ...db,
          transaction: (callback) =>
            db.transaction(async (trx) => {
              const result = await callback(trx);
              seen = (await trx.raw("show lock_timeout")).rows[0].lock_timeout;
              statementSeen = (await trx.raw("show statement_timeout")).rows[0]
                .statement_timeout;
              return result;
            }),
        };
        globalThis.strapi = createStrapi(connection);
        await createOrder([{ compositeId: COAL, quantity: 1 }]);
        assert.equal(LOCK_WAIT.budgetMs, 20 * 1000);
        const seenMs = seen.endsWith("ms")
          ? Number.parseInt(seen, 10)
          : Number.parseInt(seen, 10) * 1000;
        assert.ok(seenMs > 19 * 1000 && seenMs <= 20 * 1000, seen);
        assert.equal(seen, statementSeen);
      }
    );

    test("reserving stock for a row that cannot be found fails loudly", async () => {
      await assert.rejects(
        reserveStockForOrder(strapi, 4242),
        /Order 4242 was not found/
      );
    });

    test("stock items ignore malformed stored lines and merge duplicates", () => {
      assert.deepEqual(
        getStockItems([
          { compositeId: "b", odId: 2, quantity: 1, name: "B" },
          { compositeId: "b", quantity: 2 },
          { odId: 7, quantity: 1 },
          { odId: null, quantity: 1 },
          { compositeId: "c", quantity: 0 },
          null,
        ]),
        [
          { compositeId: "b", odId: 2, name: "B", quantity: 3 },
          { odId: 7, name: null, quantity: 1 },
        ]
      );
      assert.deepEqual(getStockItems(undefined), []);
      assert.deepEqual(getStockItems("not json"), []);
    });
  });
}
