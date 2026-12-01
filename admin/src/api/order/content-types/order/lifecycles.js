const {
  ORDER_UID,
  prepareOrderData,
  reserveStockForOrder,
  syncOrderUpdate,
} = require("../../utils/order-stock");
const {
  takeContentManagerStatus,
} = require("../../utils/content-manager-status");

const applyContentManagerStatus = (data) => {
  const stashed = takeContentManagerStatus(strapi);
  if (stashed) data.status = stashed.value;
};

module.exports = {
  async beforeCreate(event) {
    applyContentManagerStatus(event.params.data);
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
          `Order ${result.id} was created without reserved stock`,
          deleteError
        );
      }
      throw error;
    }
  },
  async beforeUpdate(event) {
    const { where, data } = event.params;
    if (!data) return;
    applyContentManagerStatus(data);
    delete data.stockReserved;
    delete data.notifyClaimedAt;
    if (data.notifiedAt === null) delete data.notifiedAt;
    await syncOrderUpdate(strapi, where, data);
  },
};
