const {
  ORDER_UID,
  prepareOrderData,
  reserveStockForOrder,
  syncOrderUpdate,
} = require("../../utils/order-stock");
const { protectedFields } = require("../../../../order-portal/events");
const { orderAmounts } = require("../../utils/order-amounts");
const { indexOrder } = require("../../../../customer-account/order-index");
const { enabled, portalCall, submission, PortalError } = require("../../../../order-portal/types");
const { invalidOrder } = require("../../utils/order-pricing");
const { enforceOrderLimit } = require("../../utils/order-limit");
const { commandWillRefresh } = require("../../utils/order-status");
const { ACTIVE, ORDER_REFRESH_UID } = require("../../utils/order-domain");
const { queueActiveRefresh } = require("../../../../order-telegram/active-scheduler");
const { queueOrderPin } = require("../../../../order-telegram/pins");
const { queueOrderReport } = require("../../../../order-report/events");
const { linesMatchPost } = require("../../../../order-telegram/posts");
const { TRACKING, trackStatusChange, invalidatePoll } = require("../../../../order-tracking/store");
const { resetReviews } = require("../../../../order-tracking/reviews");

const dropPaymentMarks = (data) => {
  delete data.paid;
  delete data.refund;
  delete data.refundAmount;
  delete data.deliveryLoss;
  delete data.deliveryLossChangedAt;
  delete data.deliveryLossMessageId;
};

const syncTracking = async (trx, orderId, previous, data, recipientChanged) => {
  const checkPost = () => linesMatchPost(strapi, { ...previous, id: orderId, orderStatus: data.orderStatus });
  const matchesPost = () => strapi.db.savepoint(checkPost).catch((error) => {
    strapi.log.warn(`Post lookup failed, clearing parcel positions (${error?.code ?? error?.name ?? "unknown"})`);
    throw error;
  });
  const tracked = data.orderStatus === previous.orderStatus
    ? await trx(TRACKING).where({ order_id: orderId }).where("total", ">", 0).first("total")
    : await trackStatusChange(trx, orderId, previous, data, matchesPost);
  if (!tracked) return false;
  if (recipientChanged) await invalidatePoll(trx, orderId);
  const active = ACTIVE.includes(data.orderStatus);
  if (recipientChanged || !ACTIVE.includes(previous.orderStatus) || !active) {
    await resetReviews(strapi, trx, orderId, { active, clearPositions: tracked.keepPositions === false });
  }
  return true;
};

module.exports = {
  async beforeCreate(event) {
    const { data } = event.params;
    if (data) {
      if (!submission.getStore()) {
        for (const field of protectedFields) delete data[field];
        if (data.idempotencyKey?.startsWith("v2.") || data.requestHash?.startsWith("v2.")) throw invalidOrder();
      }
      delete data.originalItems;
      delete data.notifyDelivery;
      delete data.cancelReason;
      dropPaymentMarks(data);
    }
    await portalCall.run(true, () => enforceOrderLimit(strapi, data));
    const context = submission.getStore();
    await prepareOrderData(strapi, data, context?.pricing);
    const checkout = context?.checkout;
    if (checkout && !context.pricing) {
      const { amountWithDiscount } = orderAmounts(data.order);
      if (amountWithDiscount !== checkout.expectedTotal) {
        throw new PortalError(409, "TOTAL_CHANGED", { expectedTotal: amountWithDiscount });
      }
    }
  },
  async afterCreate(event) {
    const { result } = event;
    if (!result) return;
    try {
      await reserveStockForOrder(strapi, result.id);
    } catch (error) {
      try {
        await strapi.db.query(ORDER_UID).delete({ where: { id: result.id } });
      } catch (deleteError) {
        strapi.log.error(
          strapi.db.inTransaction()
            ? `Order ${result.id} could not be removed after its stock reservation failed, so it is gone only if the surrounding transaction rolls back`
            : `Order ${result.id} was created without reserved stock`,
          deleteError
        );
      }
      throw error;
    }
    if (!submission.getStore() && enabled(strapi)) {
      await strapi.db.savepoint(() => indexOrder(result, strapi)).catch(() =>
        strapi.log.warn("Order search index update deferred")
      );
    }
    queueOrderReport(strapi, result.id);
    queueActiveRefresh(strapi);
  },
  async beforeUpdate(event) {
    const { where, data } = event.params;
    if (!data) return;
    for (const field of protectedFields) delete data[field];
    delete data.idempotencyKey;
    delete data.requestHash;
    delete data.stockReserved;
    delete data.originalItems;
    delete data.notifyClaimedAt;
    delete data.notifyDelivery;
    dropPaymentMarks(data);
    if (data.notifiedAt === null) delete data.notifiedAt;
    await syncOrderUpdate(strapi, where, data, syncTracking, (context, orderId) =>
      strapi.service(ORDER_REFRESH_UID).schedule(context, orderId, { inReply: commandWillRefresh(orderId) })
    );
  },
  afterUpdate(event) {
    if (event.result?.id == null) return;
    queueOrderReport(strapi, event.result.id);
    queueActiveRefresh(strapi);
    queueOrderPin(strapi, event.result.id);
  },
  afterDelete() {
    queueActiveRefresh(strapi);
  },
  afterDeleteMany() {
    queueActiveRefresh(strapi);
  },
};
