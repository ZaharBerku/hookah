"use strict";

const { errors } = require("@strapi/utils");
const { ORDER_UID, ERROR_CODES } = require("./order-stock");

const countOrder = (strapi, id) =>
  strapi.db.query(ORDER_UID).count({ where: { id } });

// Strapi resolves a top-level commit even when the database rejects it. The
// lookup is retried once because the pool can hand back the dropped connection.
const confirmOrderSaved = async (strapi, order) => {
  const saved = await countOrder(strapi, order.id).catch(() =>
    countOrder(strapi, order.id)
  );
  if (saved > 0) return;
  strapi.log.error(
    `Order ${order.id} was reported as created, but the database did not commit it`
  );
  throw new errors.ApplicationError(
    "The order could not be saved. Try again in a moment.",
    { code: ERROR_CODES.stockBusy }
  );
};

const orderDocumentMiddleware = (strapi) => async (context, next) => {
  const result = await next();
  if (
    context.uid === ORDER_UID &&
    context.action === "create" &&
    result?.id != null &&
    !strapi.db.inTransaction()
  ) {
    await confirmOrderSaved(strapi, result);
  }
  return result;
};

module.exports = { orderDocumentMiddleware };
