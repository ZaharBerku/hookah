"use strict";

const { PRODUCT } = require("../compatibility/rules");
const { refreshStorefrontCoalesced } = require("./refresh");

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
  });
}

module.exports = { registerMediaRefresh };
