"use strict";
const { intArg, nonNull } = require("nexus");
const {
  productDocumentMiddleware,
} = require("./api/product/utils/document-middleware");
const { typeDocumentMiddleware } = require("./api/type/utils/document-middleware");
const { resolveUpdateLikes } = require("./api/product/utils/likes");
const { fillStockBase } = require("./api/product/utils/stock");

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
          },
        }),
      ],
      resolversConfig: {
        "Mutation.updateProductByOdId": {
          auth: {
            scope: ["api::product.product.update"],
          },
        },
      },
    }));
  },
  async bootstrap({ strapi }) {
    const filled = await fillStockBase(strapi);
    if (filled > 0) {
      strapi.log.info(`stockBase set from numberOf on ${filled} product rows`);
    }
  },
};
