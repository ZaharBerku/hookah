const {
  CANCELLED_STATUS,
  ORDER_UID,
  prepareOrderData,
  reserveStockForOrder,
  syncOrderUpdate,
} = require("../../utils/order-stock");
const { enforceOrderLimit } = require("../../utils/order-limit");
const { queueHeaderRefresh } = require("../../../../order-telegram/header");
const { queueActiveRefresh } = require("../../../../order-telegram/active-scheduler");
const { queueOrderPin } = require("../../../../order-telegram/pins");
const { queueOrderReport } = require("../../../../order-report/events");
const { ADMIN_PANEL } = require("../../../../order-telegram/texts");
const { linesMatchPost } = require("../../../../order-telegram/posts");
const { trackStatusChange } = require("../../../../order-tracking/store");

const dropPaymentMarks = (data) => {
  delete data.paid;
  delete data.refund;
  delete data.refundAmount;
};

const instantOf = (value) => {
  if (value === undefined || value === null || value === "") return null;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
};

// The admin form echoes the stamp it loaded; only a time later than the stored one is set by the caller.
const stampStatusChange = (data) => async (trx, orderId, previous) => {
  const sent = instantOf(data.statusChangedAt);
  const storedAt = instantOf(previous.statusChangedAt);
  if (sent === null || (storedAt !== null && sent <= storedAt)) {
    data.statusChangedBy = ADMIN_PANEL;
    data.statusChangedAt = new Date();
    data.statusCommentId = null;
  }
  if (data.orderStatus !== CANCELLED_STATUS) data.cancelReason = null;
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
    await syncOrderUpdate(strapi, where, data, stampStatusChange(data));
  },
  afterUpdate(event) {
    if (event.result?.id == null) return;
    queueHeaderRefresh(strapi, event.result.id);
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
