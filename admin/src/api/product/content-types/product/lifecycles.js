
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

// module.exports = {
//   async beforeCreate(event) {
//     const latestProduct = await strapi.query("api::product.product").findOne({
//       orderBy: { odId: "desc" },
//     });
//     if (event.params.data.locale === "uk") {
//       const newOdId = latestProduct ? latestProduct.odId + 1 : 1;
//       event.params.data.odId = newOdId;
//       event.params.data.compositeId = `${newOdId}-${event.params.data.slug}`;
//     }
//   },
//   async afterCreate(event) {
//     const productWithComponents = await strapi.entityService.findOne(
//       "api::product.product",
//       event.result.id,
//       {
//         // @ts-ignore
//         populate: "deep",
//       }
//     );
//     await strapi.entityService.update('api::product.product', event.result.id, {
//       data: {
//         // @ts-ignore
//         productOdId: productWithComponents.product.at(0)[productWithComponents.category.name].id,
//       },
//     });
//   },
//   async afterUpdate(event) {
//     if (
//       !event.params.data.compositeId &&
//       event.params.data.odId &&
//       event.params.data.slug
//     ) {
//       event.params.data.compositeId = `${event.params.data.odId}-${event.params.data.slug}`;
//     } else if (!event.params.data.compositeId) {
//       const latestProduct = await strapi.query("api::product.product").findOne({
//         orderBy: { odId: "desc" },
//         where: { locale: "uk" },
//       });
//       const newOdId = latestProduct.length > 0 ? latestProduct[0].odId + 1 : 1;
//       event.params.data.odId = newOdId;
//       event.params.data.compositeId = `${newOdId}-${event.params.data.slug}`;
//     }
//   },
// };
// 