import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const migrationsDir = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "database",
  "migrations"
);
const orderSchema = require("../src/api/order/content-types/order/schema.json");
const productSchema = require("../src/api/product/content-types/product/schema.json");
const notificationRoutes = require("../src/api/order/routes/notification.js");
const {
  LOCK_WAIT,
  RESERVATION_MAX_AGE_MS,
  getStockItems,
} = require("../src/api/order/utils/order-stock.js");
const {
  NOTIFY_CLAIM_TTL_MS,
} = require("../src/api/order/utils/order-notification.js");

test("orders keep one row each, without draft and publish", () => {
  assert.equal(orderSchema.options.draftAndPublish, false);
});

test("the order schema declares a column-level unique index for the idempotency key", () => {
  assert.equal(orderSchema.attributes.idempotencyKey.unique, true);
  assert.equal(orderSchema.attributes.idempotencyKey.column.unique, true);
});

test("the order schema stores the last name and the notification timestamps", () => {
  assert.equal(orderSchema.attributes.lastName.type, "string");
  assert.equal(orderSchema.attributes.notifiedAt.type, "datetime");
  assert.equal(orderSchema.attributes.notifyClaimedAt.type, "datetime");
  assert.equal(orderSchema.attributes.status, undefined);
  assert.deepEqual(orderSchema.attributes.orderStatus.enum, [
    "Виконано",
    "Скасовано",
    "В обробці",
    "Підтверджено",
    "Відправлено",
  ]);
});

test("the order stores who changed the status and when it was posted", () => {
  const { attributes } = orderSchema;
  assert.equal(attributes.statusChangedBy.type, "string");
  assert.equal(attributes.statusChangedAt.type, "datetime");
  assert.equal(attributes.statusCommentId.type, "biginteger");
  assert.equal(attributes.postedAt.type, "datetime");
  assert.deepEqual(attributes.posts, {
    type: "relation",
    relation: "oneToMany",
    target: "api::order-post.order-post",
    mappedBy: "order",
  });
  assert.deepEqual(attributes.comments, {
    type: "relation",
    relation: "oneToMany",
    target: "api::order-comment.order-comment",
    mappedBy: "order",
  });
});

test("the order keeps the cancel reason, the original items and its change log", () => {
  const { attributes } = orderSchema;
  assert.deepEqual(attributes.cancelReason, {
    type: "enumeration",
    enum: ["client_refused", "supplier_out"],
  });
  assert.deepEqual(attributes.originalItems, { type: "json" });
  assert.deepEqual(attributes.changes, {
    type: "relation",
    relation: "oneToMany",
    target: "api::order-change.order-change",
    mappedBy: "order",
  });
});

test("the order keeps its payment marks", () => {
  const { attributes } = orderSchema;
  assert.deepEqual(attributes.paid, { type: "boolean" });
  assert.deepEqual(attributes.refund, { type: "enumeration", enum: ["full", "partial"] });
  assert.deepEqual(attributes.refundAmount, { type: "integer" });
  assert.deepEqual(attributes.deliveryLoss, { type: "integer" });
});

test("the order keeps which ↩️ command set its delivery loss and when, hidden from the API, the order form and the order list", () => {
  const hidden = { private: true, configurable: false, pluginOptions: { "content-manager": { visible: false } } };
  assert.deepEqual(orderSchema.attributes.deliveryLossChangedAt, { type: "datetime", ...hidden });
  assert.deepEqual(orderSchema.attributes.deliveryLossMessageId, { type: "biginteger", searchable: false, ...hidden });
  for (const name of ["deliveryLossChangedAt", "deliveryLossMessageId"]) {
    assert.deepEqual(orderSchema.config.attributes[name], { hidden: true }, name);
    assert.deepEqual(orderSchema.config.metadatas[name], {
      edit: { visible: false, editable: false },
      list: { searchable: false, sortable: false },
    }, name);
  }
});

test("the item snapshot, the change log and the payment marks are read-only on the order form", () => {
  for (const name of ["originalItems", "changes", "paid", "refund", "refundAmount", "deliveryLoss"]) {
    assert.equal(orderSchema.config.metadatas[name].edit.editable, false, name);
  }
});

test("the order form leaves the marks set from Telegram out of its patch", async () => {
  const { orderPatch } = await import("../src/admin/order-form.mjs");
  const initial = {
    name: "Old", paid: null, refund: null, refundAmount: null, deliveryLoss: null,
    deliveryLossChangedAt: null, deliveryLossMessageId: null,
  };
  const data = {
    name: "New", paid: true, refund: "full", refundAmount: 5, deliveryLoss: 180,
    deliveryLossChangedAt: "2026-01-01T00:00:00.000Z", deliveryLossMessageId: "7",
  };
  assert.deepEqual(orderPatch(initial, data), { name: "New" });
});

test("the delivery type and courier address are optional fields, so older orders stay valid", () => {
  assert.deepEqual(orderSchema.attributes.deliveryType, {
    type: "enumeration",
    enum: ["warehouse", "courier"],
  });
  for (const field of ["street", "house", "apartment"]) {
    assert.deepEqual(orderSchema.attributes[field], { type: "string" }, field);
  }
});

test("the order status keeps the status column and moves the admin settings to its new name", () => {
  assert.equal(orderSchema.attributes.orderStatus.columnName, "status");
  const migrations = readdirSync(migrationsDir).filter((name) =>
    name.endsWith(".js")
  );
  const rename = "2026.12.01T00.00.00.000.rename-order-status.js";
  assert.equal(migrations.sort()[0], rename);
  const calls = [];
  const db = {
    schema: {
      applyAttributeRenames: async (knex, op) => calls.push([knex, op]),
    },
  };
  return require(join(migrationsDir, rename))
    .up("knex", db)
    .then(() => {
      assert.deepEqual(calls, [
        [
          "knex",
          { renames: { "api::order.order": { status: "orderStatus" } } },
        ],
      ]);
    });
});

test("the lock budget, reservation limit and claim lifetime keep their values", () => {
  assert.equal(LOCK_WAIT.budgetMs, 20 * 1000);
  assert.equal(RESERVATION_MAX_AGE_MS, 90 * 1000);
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
  assert.deepEqual(
    getStockItems(JSON.stringify([{ compositeId: "a", quantity: 2 }])),
    [{ compositeId: "a", name: null, quantity: 2 }]
  );
});
