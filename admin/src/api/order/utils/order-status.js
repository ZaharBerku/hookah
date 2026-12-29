"use strict";

const { createHmac } = require("node:crypto");
const { AsyncLocalStorage } = require("node:async_hooks");
const { errors } = require("@strapi/utils");
const { ORDER_UID, STATUS } = require("./order-domain");
const { ADMIN_PANEL } = require("./order-uk");

const transitions = new AsyncLocalStorage();
const instant = (value) => value == null ? null : new Date(value).getTime();
const REASON_FIELDS = new Set(["orderStatus", "statusChangedAt", "cancelReason", "updatedAt", "publishedAt"]);

const commandWillRefresh = (id) => {
  const source = transitions.getStore();
  return source?.id === id && source.refreshInReply;
};

const statusActor = (id) => {
  const source = transitions.getStore();
  return source?.id === id ? source.actor : "admin";
};

const statusToken = (strapi, id, { orderStatus, statusChangedAt, cancelReason }) =>
  createHmac("sha256", strapi.config.get("admin.auth.secret"))
    .update(JSON.stringify(["order-status", id, orderStatus, instant(statusChangedAt), cancelReason]))
    .digest("base64url");

const updateOrderStatus = (strapi, order, data, { refreshInReply = false, actor = "command" } = {}) =>
  transitions.run({ id: order.id, ...data, refreshInReply, actor }, () =>
    strapi.documents(ORDER_UID).update({ documentId: order.documentId, data })
  );

const conflict = (ctx) => {
  const message = "The order has changed. Reload the order and review the status before saving.";
  if (ctx) ctx.throw(409, message);
  throw new errors.ApplicationError(message, { code: "ORDER_STATUS_CONFLICT" });
};

const statusIntent = (strapi, data) => {
  const source = transitions.getStore();
  const ctx = strapi.requestContext.get();
  const form = ctx?.params?.model === ORDER_UID && ctx.method === "PUT";
  const version = form && ctx.state.orderStatusVersion;
  const checksTime = form || Object.hasOwn(data, "statusChangedAt");
  const expected = instant(version && typeof version === "object" ? version.at : data.statusChangedAt);
  const reason = data.cancelReason;
  const reasonOnly = data.orderStatus === undefined && !checksTime;
  const stampedReason = !ctx && expected !== null && Object.keys(data).every((key) => REASON_FIELDS.has(key));
  const metadataOnly = data.orderStatus === undefined && !version &&
    (Object.hasOwn(data, "statusCommentId") || Object.hasOwn(data, "statusChangedBy"));
  delete data.statusChangedBy;
  delete data.statusChangedAt;
  delete data.statusCommentId;
  delete data.cancelReason;

  return (orderId, previous) => {
    const trusted = source?.id === orderId && source.orderStatus === data.orderStatus;
    const stored = instant(previous.statusChangedAt);
    const changed = data.orderStatus !== undefined && data.orderStatus !== previous.orderStatus;
    const editsReason = reason !== undefined && !metadataOnly;
    if (!trusted && (data.orderStatus !== undefined || editsReason || version)) {
      if (typeof version === "string") {
        if (version !== statusToken(strapi, orderId, previous)) conflict(ctx);
      } else {
        if (checksTime && expected !== stored) conflict(ctx);
        if (version && (version.status !== previous.orderStatus || version.reason !== previous.cancelReason)) conflict(ctx);
      }
    }
    if (!changed) {
      if (editsReason && previous.orderStatus === STATUS.cancelled && (trusted || version || stampedReason || reasonOnly)) {
        return { cancelReason: reason };
      }
      return {};
    }
    const at = trusted ? instant(source.statusChangedAt) : Date.now();
    return {
      statusChangedBy: trusted ? source.statusChangedBy : ADMIN_PANEL,
      statusChangedAt: new Date(Math.max(at, (stored ?? 0) + 1)),
      statusCommentId: trusted ? source.statusCommentId : null,
      cancelReason: data.orderStatus === STATUS.cancelled ? reason ?? null : null,
    };
  };
};

module.exports = { commandWillRefresh, statusToken, statusActor, statusIntent, updateOrderStatus };
