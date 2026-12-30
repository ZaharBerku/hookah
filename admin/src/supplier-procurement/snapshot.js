"use strict";

const { DISPOSITION, ORDER_REASON, readRevisions } = require("./orders");

const readSnapshot = async (strapi, read) => {
  if (strapi.db.inTransaction()) {
    throw new Error("A procurement snapshot cannot join an open transaction");
  }
  return strapi.db.transaction(async ({ trx }) => {
    if (strapi.db.dialect.client === "postgres") {
      await trx.raw("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
    }
    return read(trx);
  });
};

const changedOrders = async (strapi, orders) => {
  const orderIds = [...new Set(orders.map((order) => order.orderId))];
  if (!orderIds.length) return new Set();
  // The root connection never joins a snapshot that is still open.
  const current = await readRevisions(strapi, strapi.db.connection, orderIds);
  return new Set(
    orders
      .filter((order) => (current.get(order.orderId) ?? null) !== order.revision)
      .map((order) => order.orderId)
  );
};

const markChanged = (order) => ({
  ...order,
  disposition: DISPOSITION.review,
  reason: ORDER_REASON.changed,
  lines: [],
});

module.exports = { readSnapshot, changedOrders, markChanged };
