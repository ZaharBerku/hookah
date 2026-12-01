
/*
 *
 * ============================================================
 * WARNING: THIS FILE HAS BEEN COMMENTED OUT
 * ============================================================
 *
 * CONTEXT:
 *
 * The lifecycles.js file has been commented out to prevent unintended side effects when starting Strapi 5 for the first time after migrating to the document service.
 *
 * STRAPI 5 introduces a new document service that handles lifecycles differently compared to previous versions. Without migrating your lifecycles to document service middlewares, you may experience issues such as:
 *
 * - `unpublish` actions triggering `delete` lifecycles for every locale with a published entity, which differs from the expected behavior in v4.
 * - `discardDraft` actions triggering both `create` and `delete` lifecycles, leading to potential confusion.
 *
 * MIGRATION GUIDE:
 *
 * For a thorough guide on migrating your lifecycles to document service middlewares, please refer to the following link:
 * [Document Services Middlewares Migration Guide](https://docs.strapi.io/dev-docs/migration/v4-to-v5/breaking-changes/lifecycle-hooks-document-service)
 *
 * IMPORTANT:
 *
 * Simply uncommenting this file without following the migration guide may result in unexpected behavior and inconsistencies. Ensure that you have completed the migration process before re-enabling this file.
 *
 * ============================================================
 */

// const {
//   ORDER_UID,
//   prepareOrderData,
//   reserveStockForOrder,
//   syncOrderUpdate,
// } = require("../../utils/order-stock");
// 
// module.exports = {
//   async beforeCreate(event) {
//     await prepareOrderData(strapi, event.params.data);
//   },
//   async afterCreate(event) {
//     const { result } = event;
//     if (!result) return;
//     try {
//       await reserveStockForOrder(strapi, result.id);
//     } catch (error) {
//       try {
//         await strapi.db.query(ORDER_UID).delete({ where: { id: result.id } });
//       } catch (deleteError) {
//         strapi.log.error(
//           `Order ${result.id} was created without reserved stock`,
//           deleteError
//         );
//       }
//       throw error;
//     }
//   },
//   async beforeUpdate(event) {
//     const { where, data } = event.params;
//     if (!data) return;
//     delete data.stockReserved;
//     delete data.notifyClaimedAt;
//     if (data.notifiedAt === null) delete data.notifiedAt;
//     await syncOrderUpdate(strapi, where, data);
//   },
// };
// 