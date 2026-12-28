"use strict";

const { parseOrderItems } = require("../api/order/utils/order-stock");
const { STATUS } = require("../api/order/utils/order-domain");

const ORDER_UID = "api::order.order";
const STATUS_TRACKED_FROM = new Date("2026-12-13T22:00:00.000Z");

const hasProduct = (order, odId) => {
  const items = parseOrderItems(order.order);
  return (
    Array.isArray(items) &&
    items.some((item) => Number(item?.odId) === odId && Number(item?.quantity) > 0)
  );
};

const counts = (order) =>
  order.orderStatus === STATUS.done ||
  (new Date(order.createdAt).getTime() < STATUS_TRACKED_FROM.getTime() &&
    order.orderStatus !== STATUS.cancelled);

const samePhone = (stored, phone) => {
  const digits = String(stored ?? "").replace(/\D/g, "");
  return digits.length >= 10 && digits.length <= 12 && digits.slice(-9) === phone.slice(-9);
};

const findEligibleOrder = async (strapi, { phone, odId }) => {
  const candidates = await strapi.db.query(ORDER_UID).findMany({
    where: { phoneNumber: { $contains: phone.slice(-2) } },
    select: ["id", "phoneNumber", "orderStatus", "order", "createdAt"],
    orderBy: { id: "desc" },
  });
  const match = candidates.find(
    (order) => samePhone(order.phoneNumber, phone) && counts(order) && hasProduct(order, odId)
  );
  return match ? { id: match.id } : null;
};

module.exports = { STATUS_TRACKED_FROM, findEligibleOrder };
