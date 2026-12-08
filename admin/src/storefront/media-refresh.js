"use strict";

const { PRODUCT } = require("../compatibility/rules");
const { notifyStorefront, refreshStorefrontCoalesced } = require("./refresh");
const { productsUsingFile, siteUsesFile } = require("./product-scope");

const warn = (strapi, message) => {
  try {
    strapi.log.warn(message);
  } catch {}
};

function registerMediaRefresh(strapi) {
  strapi.db.lifecycles.subscribe({
    models: ["plugin::upload.file"],
    async beforeDelete({ params, state }) {
      if (!params.where?.id) return;
      state.publishedPreview = await strapi.db.query(PRODUCT).findOne({
        select: ["id"],
        where: { previewImage: { id: params.where.id }, publishedAt: { $notNull: true } },
      });
    },
    async afterDelete({ result, state }) {
      if (!result || !state.publishedPreview) return;
      await strapi.db.transaction(({ onCommit }) => {
        onCommit(() => refreshStorefrontCoalesced(strapi, { reason: "a product preview removal" }));
      });
    },
    // Looked up after the commit: a statement failing inside the update's transaction would make
    // PostgreSQL roll the whole update back at COMMIT, without an error.
    async afterUpdate({ result, params }) {
      const id = result?.id ?? params?.where?.id;
      if (id == null) return;
      await strapi.db.transaction(({ onCommit }) => {
        onCommit(async () => {
          try {
            const change = (await siteUsesFile(strapi, id))
              ? { all: true, reason: "a site image change" }
              : { products: await productsUsingFile(strapi, id), reason: "a product image change" };
            if (!change.all && !change.products.length) return;
            await notifyStorefront(strapi, change);
          } catch (error) {
            warn(strapi, `Storefront refresh after a media change was not scheduled: ${error?.message ?? error}`);
          }
        });
      });
    },
  });
}

module.exports = { registerMediaRefresh };
