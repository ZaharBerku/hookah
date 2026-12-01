"use strict";
const { intArg, nonNull } = require("nexus");
const { resolveUpdateLikes } = require("./api/product/utils/likes");

module.exports = {
  register({ strapi }) {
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
  bootstrap(/*{ strapi }*/) {},
};
