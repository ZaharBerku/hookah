"use strict";

const { errors } = require("@strapi/utils");
const { ORDER_UID, ERROR_CODES } = require("./order-stock");
const { STATUS, AUTO_CONFIRMED } = require("./order-domain");
const { isApiToken } = require("../../../net/request-gate");
const { portalCall } = require("../../../order-portal/types");

function staffDelivery(ctx, where) {
  const { auth, route } = ctx.state;
  if (!isApiToken(auth) || auth.credentials?.type !== "custom") return false;
  if (["order.claimNotification", "order.markNotified"].includes(route.handler)) {
    return auth.ability?.can("api::order." + route.handler);
  }
  if (ctx.path !== "/graphql" || !where || !auth.ability?.can("api::order.order.claimNotification")) return false;
  const repost = typeof where.documentId?.$eq === "string" && Object.keys(where).length === 1;
  const sweep = where.idempotencyKey?.$notNull === true && where.notifiedAt?.$null === true &&
    (where.notifyClaimedAt?.$null === true || where.notifyClaimedAt?.$notNull === true);
  return repost || sweep;
}

const guardPortalOrders = (strapi) => {
  const visible = ({ params }) => {
    const ctx = strapi.requestContext.get();
    if (ctx?.state?.route?.info?.type !== "content-api" || portalCall.getStore()) return;
    if (staffDelivery(ctx, params.where)) {
      if (ctx.path === "/graphql" && params.where.notifyClaimedAt?.$null === true) {
        // Apply private eligibility before pagination. Started deliveries can finish in any status.
        params.where = { $and: [params.where, { $or: [
          { orderStatus: STATUS.processing }, { ...AUTO_CONFIRMED, stockReserved: true, postedAt: { $null: true } },
        ] }] };
      }
      return;
    }
    params.where = { $and: [params.where ?? {}, { checkoutVersion: { $null: true } }] };
  };
  strapi.db.lifecycles.subscribe({
    models: [ORDER_UID],
    beforeFindOne: visible, beforeFindMany: visible, beforeCount: visible,
  });
};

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
  const ctx = strapi.requestContext.get();
  if (context.uid === ORDER_UID && ["update", "delete", "clone"].includes(context.action) &&
      ctx?.state?.route?.info?.type === "content-api" && !portalCall.getStore()) {
    const versioned = await strapi.db.connection("orders")
      .where({ document_id: context.params.documentId, checkout_version: 2 }).first("id");
    if (versioned) throw new errors.NotFoundError();
  }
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

module.exports = { orderDocumentMiddleware, guardPortalOrders };
