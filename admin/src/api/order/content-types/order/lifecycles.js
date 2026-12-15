const {
  CANCELLED_STATUS,
  ORDER_UID,
  prepareOrderData,
  reserveStockForOrder,
  syncOrderUpdate,
} = require("../../utils/order-stock");
const { queueHeaderRefresh } = require("../../../../order-telegram/header");
const { queueOrderReport } = require("../../../../order-report/events");
const { ADMIN_PANEL } = require("../../../../order-telegram/texts");

const instantOf = (value) => {
  if (value === undefined || value === null || value === "") return null;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
};

// The admin form echoes the stamp it loaded; only a time later than the stored one is set by the caller.
const carriesFreshStamp = async (where, data) => {
  const sent = instantOf(data.statusChangedAt);
  if (sent === null) return false;
  const stored = await strapi.db.query(ORDER_UID).findOne({ where, select: ["statusChangedAt"] });
  const storedAt = instantOf(stored?.statusChangedAt);
  return storedAt === null || sent > storedAt;
};

module.exports = {
  async beforeCreate(event) {
    const { data } = event.params;
    if (data) {
      delete data.originalItems;
      delete data.cancelReason;
    }
    await prepareOrderData(strapi, data);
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
  },
  async beforeUpdate(event) {
    const { where, data } = event.params;
    if (!data) return;
    delete data.stockReserved;
    delete data.originalItems;
    delete data.notifyClaimedAt;
    if (data.notifiedAt === null) delete data.notifiedAt;
    const nextStatus = data.orderStatus;
    const { statusChanged } = await syncOrderUpdate(strapi, where, data);
    if (statusChanged && nextStatus !== CANCELLED_STATUS) data.cancelReason = null;
    if (statusChanged && !(await carriesFreshStamp(where, data))) {
      data.statusChangedBy = ADMIN_PANEL;
      data.statusChangedAt = new Date();
      data.statusCommentId = null;
    }
  },
  afterUpdate(event) {
    if (event.result?.id == null) return;
    queueHeaderRefresh(strapi, event.result.id);
    queueOrderReport(strapi, event.result.id);
  },
};
