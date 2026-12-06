"use strict";
const { intArg, nonNull } = require("nexus");
const {
  productDocumentMiddleware,
} = require("./api/product/utils/document-middleware");
const { typeDocumentMiddleware } = require("./api/type/utils/document-middleware");
const { resolveChangeLikes } = require("./api/product/utils/likes");
const { fillMissingStockBase } = require("./api/product/utils/stock");
const { keepUnpublishedOrders } = require("./api/order/utils/unpublished-orders");
const { registerStorefrontRefreshRoute } = require("./storefront/admin-route");
const { registerStorefrontCatalogRoutes } = require("./storefront/catalog-routes");
const { registerStorefrontOrderRoutes } = require("./storefront/order-routes");
const { ensureCatalogState } = require("./storefront/catalog-state");
const { ensureStorefrontDelivery } = require("./storefront/delivery");
const {
  resumeStorefrontDelivery,
  stopStorefrontNotifier,
} = require("./storefront/refresh");
const {
  installProductRoutes,
  registerProductRouteQuery,
} = require("./storefront/product-routes");
const { registerStorefrontMcpTool } = require("./storefront/mcp-tool");
const { registerSetProductTobaccoTool } = require("./api/product/mcp/set-product-tobacco");
const { registerMediaUploadMcpTool } = require("./media/mcp-upload-tool");

const PRODUCT_UPDATE_AUTH = { scope: ["api::product.product.update"] };

module.exports = {
  register({ strapi }) {
    keepUnpublishedOrders(strapi);
    registerStorefrontMcpTool(strapi);
    registerSetProductTobaccoTool(strapi);
    registerMediaUploadMcpTool(strapi);
    strapi.documents.use(productDocumentMiddleware(strapi));
    strapi.documents.use(typeDocumentMiddleware(strapi));
    registerProductRouteQuery(strapi);

    const extensionService = strapi.plugin("graphql").service("extension");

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
    registerStorefrontRefreshRoute(strapi);
    registerStorefrontCatalogRoutes(strapi);
    registerStorefrontOrderRoutes(strapi);
    await ensureCatalogState(strapi);
    await ensureStorefrontDelivery(strapi);
    await fillMissingStockBase(strapi);
    await installProductRoutes(strapi);
    resumeStorefrontDelivery(strapi);
  },
  destroy({ strapi }) {
    stopStorefrontNotifier(strapi);
  },
};
