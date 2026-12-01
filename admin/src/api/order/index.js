"use strict";

const {
  keepOrderStatusInContentManager,
} = require("./utils/content-manager-status");
const { orderDocumentMiddleware } = require("./utils/document-middleware");

module.exports = {
  register({ strapi }) {
    keepOrderStatusInContentManager(strapi);
    strapi.documents.use(orderDocumentMiddleware(strapi));
  },
};
