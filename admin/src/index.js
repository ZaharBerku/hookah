"use strict";
const { intArg, nonNull } = require("nexus");
const {
  productDocumentMiddleware,
} = require("./api/product/utils/document-middleware");
const { typeDocumentMiddleware } = require("./api/type/utils/document-middleware");
const { resolveChangeLikes, resolveUpdateLikes } = require("./api/product/utils/likes");
const { fillMissingStockBase } = require("./api/product/utils/stock");

const PRODUCT_UPDATE_AUTH = { scope: ["api::product.product.update"] };

module.exports = {
  register({ strapi }) {
    strapi.documents.use(productDocumentMiddleware(strapi));
    strapi.documents.use(typeDocumentMiddleware(strapi));

    const extensionService = strapi.plugin("graphql").service("extension");

    extensionService.use(({ nexus }) => ({
      types: [
        nexus.objectType({
          name: "updateProductByOdIdPayload",
          definition(t) {
            t.field("data", { type: "ProductEntity" });
          },
        }),
        nexus.objectType({
          name: "ProductLikesPayload",
          definition(t) {
            t.nonNull.int("likes");
          },
        }),
        nexus.extendType({
          type: "Mutation",
          definition(t) {
            t.field("updateProductByOdId", {
              type: "updateProductByOdIdPayload",
              args: {
                odId: nonNull(intArg()),
                data: nonNull("ProductInput"),
                locale: "I18NLocaleCode",
              },
              resolve: (_, args) => resolveUpdateLikes(strapi, args),
            });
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
        "Mutation.updateProductByOdId": { auth: PRODUCT_UPDATE_AUTH },
        "Mutation.changeProductLikesByOdId": { auth: PRODUCT_UPDATE_AUTH },
      },
    }));
  },
  async bootstrap({ strapi }) {
    await fillMissingStockBase(strapi);
  },
};
