"use strict";

const { PRODUCT } = require("../compatibility/rules");
const { notifyStorefront, refreshStorefrontCoalesced } = require("./refresh");
const { productsUsingFile } = require("./product-scope");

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
    // A replaced or edited image keeps its URL, so the pages that show it are rebuilt with its new updatedAt.
    async afterUpdate({ result, params }) {
      const id = result?.id ?? params?.where?.id;
      if (id == null) return;
      try {
        const products = await productsUsingFile(strapi, id);
        if (!products.length) return;
        await strapi.db.transaction(({ onCommit }) => {
          onCommit(() => notifyStorefront(strapi, { products, reason: "a product image change" }));
        });
      } catch (error) {
        warn(strapi, `Storefront refresh after a media change was not scheduled: ${error?.message ?? error}`);
      }
    },
  });
}

module.exports = { registerMediaRefresh };
