"use strict";

const { STATUS } = require("./order-uk");

const ORDER_UID = "api::order.order";
const ORDER_COMMENT_UID = "api::order-comment.order-comment";
const ORDER_REFRESH_UID = "api::order-refresh.order-refresh";
const ORDER_CHANGE_UID = "api::order-change.order-change";
const ACTIVE = [STATUS.processing, STATUS.confirmed, STATUS.shipped];
const advancesTracking = (from, to) => ACTIVE.includes(from) && ACTIVE.indexOf(to) > ACTIVE.indexOf(from);
const isClosed = (status) => status === STATUS.cancelled || status === STATUS.done;
const REASON = { clientRefused: "client_refused", supplierOut: "supplier_out" };
const REFUND = { full: "full", partial: "partial" };

module.exports = { ORDER_UID, ORDER_COMMENT_UID, ORDER_CHANGE_UID, ORDER_REFRESH_UID, STATUS, REASON, REFUND, ACTIVE, advancesTracking, isClosed };
