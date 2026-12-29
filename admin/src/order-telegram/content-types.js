"use strict";

const ORDER_INCOMING_UID = "api::order-incoming.order-incoming";
const ORDER_POST_UID = "api::order-post.order-post";
const { ORDER_COMMENT_UID, ORDER_CHANGE_UID, ORDER_REFRESH_UID } = require("../api/order/utils/order-domain");
const ORDER_SHIPMENT_REVIEW_UID = "api::order-shipment-review.order-shipment-review";
const ORDER_TELEGRAM_UIDS = [
  ORDER_POST_UID,
  ORDER_COMMENT_UID,
  ORDER_CHANGE_UID,
  ORDER_INCOMING_UID,
  ORDER_REFRESH_UID,
  ORDER_SHIPMENT_REVIEW_UID,
];

module.exports = {
  ORDER_POST_UID,
  ORDER_COMMENT_UID,
  ORDER_CHANGE_UID,
  ORDER_INCOMING_UID,
  ORDER_REFRESH_UID,
  ORDER_SHIPMENT_REVIEW_UID,
  ORDER_TELEGRAM_UIDS,
};
