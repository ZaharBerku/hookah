"use strict";

const { errors } = require("@strapi/utils");

const ORDER_UID = "api::order.order";
const WRITE_HANDLERS = new Set([
  "collection-types.create",
  "collection-types.update",
  "collection-types.clone",
]);

const orderStatuses = (strapi) =>
  strapi.getModel(ORDER_UID).attributes.status.enum;

const isOrderStatus = (strapi, value) =>
  typeof value === "string" && orderStatuses(strapi).includes(value);

const stashOrderStatus = (strapi) => async (ctx, next) => {
  const { body } = ctx.request;
  if (
    ctx.params?.model === ORDER_UID &&
    body &&
    typeof body === "object" &&
    "status" in body
  ) {
    if (body.status !== null && !isOrderStatus(strapi, body.status)) {
      throw new errors.ValidationError("Invalid order status");
    }
    ctx.state.orderStatus = { value: body.status };
    delete body.status;
  }
  return next();
};

const takeContentManagerStatus = (strapi) => {
  const state = strapi.requestContext?.get()?.state;
  const stashed = state?.orderStatus;
  if (stashed) delete state.orderStatus;
  return stashed;
};

// Content Manager reads a body or document "status" as the draft/publish
// state, which hides and rejects the order's own status attribute.
const keepOrderStatusInContentManager = (strapi) => {
  const contentManager = strapi.plugin("content-manager");
  for (const route of contentManager.routes.admin.routes) {
    if (!WRITE_HANDLERS.has(route.handler)) continue;
    route.config = route.config || {};
    route.config.middlewares = [
      ...(route.config.middlewares || []),
      stashOrderStatus(strapi),
    ];
  }
  const metadata = contentManager.service("document-metadata");
  const { formatDocumentWithMetadata, getStatus } = metadata;
  metadata.formatDocumentWithMetadata = async function (uid, document, opts) {
    const result = await formatDocumentWithMetadata.call(
      this,
      uid,
      document,
      opts
    );
    if (uid === ORDER_UID && document && result?.data) {
      result.data.status = document.status;
    }
    return result;
  };
  metadata.getStatus = function (document, ...rest) {
    return isOrderStatus(strapi, document?.status)
      ? document.status
      : getStatus.call(this, document, ...rest);
  };
};

module.exports = {
  keepOrderStatusInContentManager,
  takeContentManagerStatus,
};
