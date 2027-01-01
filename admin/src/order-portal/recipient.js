"use strict";

const { cleanText } = require("../customer-account/delivery");

const RECIPIENT_FIELDS = [
  "name", "lastName", "phoneNumber", "address", "department", "deliveryType", "street", "house", "apartment",
];
const SHIPPING_FIELDS = [...RECIPIENT_FIELDS, "otherRecipient"];

function deliveryRecipient(order) {
  const recipient = Object.fromEntries(RECIPIENT_FIELDS.map((key) => [key, order[key]]));
  if (order.otherRecipient != null) {
    const { name, lastName, phone } = typeof order.otherRecipient === "string"
      ? JSON.parse(order.otherRecipient) : order.otherRecipient;
    Object.assign(recipient, { name, lastName, phoneNumber: phone });
  }
  return recipient;
}

const deliveryTypeOf = (order) => {
  if (["courier", "warehouse"].includes(order.deliveryType)) return order.deliveryType;
  return order.deliveryType == null && order.department && !order.street && !order.house ? "warehouse" : null;
};

function ownDelivery(actor, order) {
  if (!actor.customerId || actor.source === "guest" || order.otherRecipient != null) return null;
  const cityLabel = cleanText(order.address, 200);
  const deliveryType = deliveryTypeOf(order);
  if (!cityLabel || !deliveryType) return null;
  if (deliveryType === "warehouse") {
    const warehouseLabel = cleanText(order.department, 300);
    return warehouseLabel && { deliveryType, cityLabel, warehouseLabel };
  }
  const street = cleanText(order.street, 200);
  const house = cleanText(order.house, 50);
  const apartment = cleanText(order.apartment, 50);
  if (!street || !house || (order.apartment && !apartment)) return null;
  return { deliveryType, cityLabel, street, house, ...(apartment && { apartment }) };
}

module.exports = { RECIPIENT_FIELDS, SHIPPING_FIELDS, deliveryRecipient, deliveryTypeOf, ownDelivery };
