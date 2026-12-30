"use strict";
const { PRIVATE_TYPES, guardCustomerData } = require("./customer-account/types");
const { registerCustomerPermissions, registerCustomerRoutes } = require("./customer-account/admin-routes");
const { guardPortalOrders } = require("./api/order/utils/document-middleware");
const { revokeBlockedSessions } = require("./customer-account/sessions");
const { scheduleExpiry } = require("./customer-account/expiry");
const { intArg, nonNull } = require("nexus");
const {
  productDocumentMiddleware,
} = require("./api/product/utils/document-middleware");
const { typeDocumentMiddleware } = require("./api/type/utils/document-middleware");
const { subtypeSlugMiddleware } = require("./api/subtype/utils/document-middleware");
const { bongHeightMiddleware } = require("./api/bong/utils/document-middleware");
const { podBucketMiddleware } = require("./api/pod/utils/document-middleware");
const { promocodeCategoryMiddleware } = require("./api/promocode/utils/document-middleware");
const { configurePromocodeEditor } = require("./api/promocode/utils/editor");
const {
  supplierItemIgnoredByMiddleware,
  supplierItemUniqueMiddleware,
} = require("./api/supplier-item/utils/document-middleware");
const {
  supplierApplyModeGuardMiddleware,
  supplierDeleteGuardMiddleware,
  supplierRunFieldsMiddleware,
} = require("./api/supplier/utils/document-middleware");
const {
  productLinkCleanupMiddleware,
  supplierItemDeleteGuardMiddleware,
  supplierLinkMiddleware,
} = require("./api/supplier-link/utils/document-middleware");
const {
  productOwnStockNameMiddleware,
  supplierOwnStockMiddleware,
} = require("./api/supplier-own-stock/utils/document-middleware");
const {
  priceRuleTargetMiddleware,
  supplierPriceRuleMiddleware,
} = require("./api/supplier-price-rule/utils/document-middleware");
const { supplierWatchSettingsMiddleware } = require("./api/supplier-watch-settings/utils/document-middleware");
const { registerOwnStockRoutes } = require("./supplier-watch/own-stock-routes");
const { registerPriceRuleRoutes } = require("./supplier-watch/price-rule-routes");
const { SUPPLIER_WATCH_UIDS } = require("./supplier-watch/content-types");
const { ensureOrderTracking } = require("./order-tracking/store");
const { ensureActiveIndex } = require("./order-telegram/active-index");
const { startOrderPins, stopOrderPins } = require("./order-telegram/pins");
const { startActiveIndex, stopActiveIndex } = require("./order-telegram/active-scheduler");
const { registerOrderTrackingRoutes } = require("./order-tracking/webhook");
const { bootTrackingWhenListening, stopTracking } = require("./order-tracking/scheduler");
const { ORDER_TELEGRAM_UIDS } = require("./order-telegram/content-types");
const { REVIEW_UID } = require("./reviews/content-types");
const { BOT_COMMAND_UID, BOT_CURSOR_UID } = require("./telegram/content-types");
const { reviewDocumentMiddleware } = require("./reviews/document-middleware");
const { reconcileProductRatings } = require("./reviews/rating");
const { bootSupplierLinks } = require("./supplier-watch/migrate-links");
const { resolveChangeLikes } = require("./api/product/utils/likes");
const { fillMissingStockBase } = require("./api/product/utils/stock");
const { syncPackWeights, weightDocumentMiddleware } = require("./api/product/utils/pack-weight");
const { keepUnpublishedOrders } = require("./api/order/utils/unpublished-orders");
const { withCallerLimits } = require("./net/body-limits");
const { registerMediaRefresh } = require("./storefront/media-refresh");
const { registerDeferredAvif } = require("./media/webp-conversion");
const { useLongCacheControl } = require("./media/replace-key");
const { routeRefreshMiddleware } = require("./storefront/route-refresh");
const { registerStorefrontRefreshRoute } = require("./storefront/admin-route");
const { stopWarm } = require("./storefront/warm");
const { registerStorefrontCatalogRoutes } = require("./storefront/catalog-routes");
const {
  bootOrderTelegramWhenListening,
  registerOrderTelegramRoutes,
  stopOrderTelegram,
} = require("./order-telegram/webhook");
const {
  bootOrderReportWhenListening,
  stopOrderReportReconcile,
} = require("./order-report/reconcile");
const { registerStorefrontOrderRoutes } = require("./storefront/order-routes");
const { registerReviewRoutes } = require("./reviews/routes");
const { ensureCatalogState } = require("./storefront/catalog-state");
const { ensureStorefrontDelivery } = require("./storefront/delivery");
const {
  resumeStorefrontDelivery,
  stopStorefrontNotifier,
} = require("./storefront/refresh");
const {
  registerProductRouteQuery,
  startProductRoutes,
  stopProductRoutes,
} = require("./storefront/product-routes");
const { registerStorefrontMcpTool } = require("./storefront/mcp-tool");
const { registerSetProductTobaccoTool } = require("./api/product/mcp/set-product-tobacco");
const { registerSetPurchasePricesTool } = require("./api/product/mcp/set-purchase-prices");
const { registerMediaUploadMcpTool } = require("./media/mcp-upload-tool");
const { registerSupplierWatchMcpTools, restrictSupplierItemMcpCosts } = require("./supplier-watch/mcp-tools");
const { registerProcurementMcpTool } = require("./supplier-procurement/mcp-tool");
const {
  bootSupplierWatchWhenListening,
  stopSupplierWatchScheduler,
} = require("./supplier-watch/scheduler");

const { compatibilityMiddleware } = require("./compatibility/document-middleware");
const { registerCatalogAssignmentInput } = require("./compatibility/catalog-mcp");
const { registerEditorRoutes } = require("./compatibility/editor-routes");
const { SET } = require("./compatibility/rules");
const { companionMiddleware } = require("./companions/document-middleware");
const { COMPANIONS } = require("./companions/kind");
const { configureCompanionEditor, registerCompanionRoutes } = require("./companions/editor");

const PRODUCT_UPDATE_AUTH = { scope: ["api::product.product.update"] };
const ratingChecks = new WeakMap();

module.exports = {
  async register({ strapi }) {
    await registerCustomerPermissions(strapi);
    strapi.get("middlewares").extend("strapi::body", withCallerLimits);
    strapi.customFields.register({ name: "document-picker", type: "string" });
    strapi.customFields.register({ name: "companion-kind", type: "string" });
    strapi.documents.use(routeRefreshMiddleware(strapi));
    strapi.documents.use(compatibilityMiddleware(strapi));
    strapi.documents.use(companionMiddleware(strapi));
    registerCatalogAssignmentInput(strapi);
    keepUnpublishedOrders(strapi);
    registerStorefrontMcpTool(strapi);
    registerSetProductTobaccoTool(strapi);
    registerSetPurchasePricesTool(strapi);
    registerMediaUploadMcpTool(strapi);
    restrictSupplierItemMcpCosts(strapi);
    registerSupplierWatchMcpTools(strapi);
    registerProcurementMcpTool(strapi);
    strapi.documents.use(productDocumentMiddleware(strapi));
    strapi.documents.use(weightDocumentMiddleware(strapi));
    strapi.documents.use(typeDocumentMiddleware(strapi));
    strapi.documents.use(subtypeSlugMiddleware(strapi));
    strapi.documents.use(bongHeightMiddleware(strapi));
    strapi.documents.use(podBucketMiddleware(strapi));
    strapi.documents.use(promocodeCategoryMiddleware(strapi));
    strapi.documents.use(supplierItemUniqueMiddleware(strapi));
    strapi.documents.use(supplierItemIgnoredByMiddleware());
    strapi.documents.use(supplierDeleteGuardMiddleware(strapi));
    strapi.documents.use(supplierApplyModeGuardMiddleware(strapi));
    strapi.documents.use(supplierRunFieldsMiddleware(strapi));
    strapi.documents.use(supplierLinkMiddleware(strapi));
    strapi.documents.use(supplierItemDeleteGuardMiddleware(strapi));
    strapi.documents.use(productLinkCleanupMiddleware(strapi));
    strapi.documents.use(supplierOwnStockMiddleware(strapi));
    strapi.documents.use(productOwnStockNameMiddleware(strapi));
    strapi.documents.use(supplierPriceRuleMiddleware(strapi));
    strapi.documents.use(priceRuleTargetMiddleware(strapi));
    strapi.documents.use(supplierWatchSettingsMiddleware(strapi));
    strapi.documents.use(reviewDocumentMiddleware(strapi));
    registerProductRouteQuery(strapi);

    const extensionService = strapi.plugin("graphql").service("extension");

    for (const uid of PRIVATE_TYPES) extensionService.shadowCRUD(uid).disable();
    extensionService.shadowCRUD("plugin::users-permissions.user").disableQueries();
    extensionService.shadowCRUD(SET).disable();
    extensionService.shadowCRUD(COMPANIONS).disable();
    for (const uid of SUPPLIER_WATCH_UIDS) extensionService.shadowCRUD(uid).disable();
    for (const uid of ORDER_TELEGRAM_UIDS) extensionService.shadowCRUD(uid).disable();
    extensionService.shadowCRUD(REVIEW_UID).disable();
    extensionService.shadowCRUD(BOT_COMMAND_UID).disable();
    extensionService.shadowCRUD(BOT_CURSOR_UID).disable();
    extensionService.use(require("./compatibility/graphql")(strapi));
    extensionService.use(require("./companions/graphql")(strapi));
    extensionService.use(require("./facets/graphql")(strapi));
    extensionService.use(require("./reviews/graphql")(strapi));
    extensionService.use(({ nexus }) => ({
      types: [
        nexus.objectType({
          name: "ProductLikesPayload",
          definition(t) {
            t.nonNull.int("likes");
          },
        }),
        nexus.extendType({
          type: "Mutation",
          definition(t) {
            t.field("changeProductLikesByOdId", {
              type: nonNull("ProductLikesPayload"),
              args: {
                odId: nonNull(intArg()),
                delta: nonNull(intArg()),
              },
              resolve: (_, args) => resolveChangeLikes(strapi, args),
            });
          },
        }),
      ],
      resolversConfig: {
        "Mutation.changeProductLikesByOdId": { auth: PRODUCT_UPDATE_AUTH },
      },
    }));
  },
  async bootstrap({ strapi }) {
    guardCustomerData(strapi);
    guardPortalOrders(strapi);
    revokeBlockedSessions(strapi);
    registerStorefrontRefreshRoute(strapi);
    registerOwnStockRoutes(strapi);
    registerCustomerRoutes(strapi);
    registerPriceRuleRoutes(strapi);
    registerMediaRefresh(strapi);
    registerDeferredAvif(strapi);
    useLongCacheControl(strapi.plugin("upload").provider);
    registerEditorRoutes(strapi);
    registerCompanionRoutes(strapi);
    await configureCompanionEditor(strapi);
    await configurePromocodeEditor(strapi);
    registerStorefrontCatalogRoutes(strapi);
    registerStorefrontOrderRoutes(strapi);
    registerReviewRoutes(strapi);
    registerOrderTelegramRoutes(strapi);
    registerOrderTrackingRoutes(strapi);
    await ensureOrderTracking(strapi);
    await ensureActiveIndex(strapi);
    await ensureCatalogState(strapi);
    await ensureStorefrontDelivery(strapi);
    await fillMissingStockBase(strapi);
    await syncPackWeights(strapi).catch((error) => strapi.log.warn(`Pack weight sync failed: ${error.message}`));
    await startProductRoutes(strapi);
    resumeStorefrontDelivery(strapi);
    await bootSupplierLinks(strapi);
    bootSupplierWatchWhenListening(strapi);
    if (process.env.NODE_ENV !== "test") {
      scheduleExpiry(strapi);
      bootOrderTelegramWhenListening(strapi);
      startActiveIndex(strapi);
      startOrderPins(strapi);
    }
    bootOrderReportWhenListening(strapi);
    bootTrackingWhenListening(strapi);
    ratingChecks.set(strapi, reconcileProductRatings(strapi));
  },
  async destroy({ strapi }) {
    await stopOrderTelegram(strapi);
    await stopActiveIndex(strapi);
    await stopOrderPins(strapi);
    await stopTracking(strapi);
    await ratingChecks.get(strapi);
    await stopSupplierWatchScheduler(strapi);
    await stopOrderReportReconcile(strapi);
    stopStorefrontNotifier(strapi);
    stopProductRoutes(strapi);
    stopWarm(strapi);
  },
};
