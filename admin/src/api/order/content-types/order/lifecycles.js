const {
  ORDER_UID,
  prepareOrderData,
  reserveStockForOrder,
  syncOrderUpdate,
} = require("../../utils/order-stock");
const { enforceOrderLimit } = require("../../utils/order-limit");
const { commandWillRefresh } = require("../../utils/order-status");
const { afterOrderCommit } = require("../../utils/order-events");
const { recordOrderRefresh, wakeOrderRefresh } = require("../../../../order-telegram/header");
const { queueActiveRefresh } = require("../../../../order-telegram/active-scheduler");
const { queueOrderPin } = require("../../../../order-telegram/pins");
const { queueOrderReport } = require("../../../../order-report/events");
const { linesMatchPost } = require("../../../../order-telegram/posts");
const { trackStatusChange } = require("../../../../order-tracking/store");

const dropPaymentMarks = (data) => {
  delete data.paid;
  delete data.refund;
  delete data.refundAmount;
};

const syncTracking = async (trx, orderId, previous, data) => {
  const checkPost = () => linesMatchPost(strapi, { ...previous, id: orderId, orderStatus: data.orderStatus });
  await trackStatusChange(trx, orderId, previous, data, () =>
    strapi.db.savepoint(checkPost).catch((error) => {
      strapi.log.warn(`Post lookup failed, clearing parcel positions (${error?.code ?? error?.name ?? "unknown"})`);
      throw error;
    })
  );
};

module.exports = {
  async beforeCreate(event) {
    const { data } = event.params;
    if (data) {
      delete data.originalItems;
      delete data.notifyDelivery;
      delete data.cancelReason;
      dropPaymentMarks(data);
    }
    await prepareOrderData(strapi, data);
    await enforceOrderLimit(strapi, data);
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
    queueOrderReport(strapi, result.id);
    queueActiveRefresh(strapi);
  },
  async beforeUpdate(event) {
    const { where, data } = event.params;
    if (!data) return;
    delete data.stockReserved;
    delete data.originalItems;
    delete data.notifyClaimedAt;
    delete data.notifyDelivery;
    dropPaymentMarks(data);
    if (data.notifiedAt === null) delete data.notifiedAt;
    await syncOrderUpdate(strapi, where, data, syncTracking, async (context, orderId) => {
      await recordOrderRefresh(strapi, context.trx, orderId);
      if (!commandWillRefresh(orderId)) afterOrderCommit(context, () => wakeOrderRefresh(strapi, orderId));
    });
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
