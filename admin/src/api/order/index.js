"use strict";

const { orderDocumentMiddleware } = require("./utils/document-middleware");
const { reportMissingOrderKeyIndex } = require("./utils/order-key-index");
const { assertStatusColumnKept } = require("./utils/status-column");

module.exports = {
  register({ strapi }) {
    strapi.documents.use(orderDocumentMiddleware(strapi));
    strapi
      .hook("strapi::content-types.beforeSync")
      .register(() => assertStatusColumnKept(strapi));
    strapi
      .hook("strapi::content-types.afterSync")
      .register(() => reportMissingOrderKeyIndex(strapi));
  },
};
