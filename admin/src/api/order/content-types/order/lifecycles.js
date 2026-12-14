const {
  ORDER_UID,
  prepareOrderData,
  reserveStockForOrder,
  syncOrderUpdate,
} = require("../../utils/order-stock");
const { queueHeaderRefresh } = require("../../../../order-telegram/header");
const { ADMIN_PANEL } = require("../../../../order-telegram/texts");

module.exports = {
  async beforeCreate(event) {
    await prepareOrderData(strapi, event.params.data);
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
  },
  async beforeUpdate(event) {
    const { where, data } = event.params;
    if (!data) return;
    delete data.stockReserved;
    delete data.notifyClaimedAt;
    if (data.notifiedAt === null) delete data.notifiedAt;
    const { statusChanged } = await syncOrderUpdate(strapi, where, data);
    if (statusChanged && data.statusChangedBy === undefined) {
      data.statusChangedBy = ADMIN_PANEL;
      data.statusChangedAt = new Date();
      data.statusCommentId = null;
    }
  },
  afterUpdate(event) {
    if (event.result?.id != null) queueHeaderRefresh(strapi, event.result.id);
  },
};
