"use strict";
const { intArg, nonNull } = require("nexus");
const {
  productDocumentMiddleware,
} = require("./api/product/utils/document-middleware");
const { typeDocumentMiddleware } = require("./api/type/utils/document-middleware");
const { parseLikes, parseOdId, setLikes } = require("./api/product/utils/likes");

const PRODUCT_UID = "api::product.product";

const defaultLocale = (strapi) => strapi.plugin("i18n").service("locales").getDefaultLocale();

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
              resolve: async (_, { odId, data, locale }) => {
                const likes = parseLikes(data);
                const count = await setLikes(strapi, parseOdId(odId), likes);
                if (count === 0) {
                  return { data: null };
                }
                const rows = await strapi.db.query(PRODUCT_UID).findMany({
                  where: { odId, locale: locale ?? (await defaultLocale(strapi)) },
                  orderBy: { publishedAt: "asc" },
                });
                return { data: rows[0] ?? { likes } };
              },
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
  bootstrap(/*{ strapi }*/) {},
};
