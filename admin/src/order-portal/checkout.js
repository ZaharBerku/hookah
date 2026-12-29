"use strict";

const { cleanText } = require("../customer-account/delivery");
const { normalizeBuyerPhone } = require("../customer-account/phone");
const { normalizeItems, MAX_ITEM_QUANTITY } = require("../api/order/utils/order-pricing");
const { STATUS } = require("../api/order/utils/order-domain");
const { hash, PortalError } = require("./types");

function invalid(field) {
  throw new PortalError(400, "INVALID_ORDER", { fields: [field] });
}

function text(value, field, max = 100, optional = false) {
  if (optional && (value == null || (typeof value === "string" && !value.trim()))) return null;
  return cleanText(value, max) ?? invalid(field);
}

function contact(input) {
  const phone = normalizeBuyerPhone(input?.phone) ?? invalid("phone");
  return {
    name: text(input.name, "name"), lastName: text(input.lastName, "lastName"),
    phone: phone.replace(/^(\+380)(..)(...)(..)(..)$/, "$1 $2 $3 $4 $5"),
  };
}

function lines(items) {
  const merged = new Map();
  for (const { compositeId, quantity } of normalizeItems(items)) {
    if (!compositeId) invalid("items");
    const total = (merged.get(compositeId) ?? 0) + quantity;
    if (total > MAX_ITEM_QUANTITY) invalid("items");
    merged.set(compositeId, total);
  }
  return [...merged].sort(([a], [b]) => a < b ? -1 : 1).map(([compositeId, quantity]) => ({ compositeId, quantity }));
}

const locales = ["uk", "ru"];
const fields = new Set([
  "version", "name", "lastName", "phone", "locale", "items", "promocode", "city", "deliveryType", "warehouses",
  "street", "house", "apartment", "comment", "terms", "contactMode", "paymentMethod", "otherRecipient",
  "telegramIntent", "expectedTotal", "idempotencyKey",
]);

function normalizeCheckout(input) {
  if (input?.version !== 2 || Object.keys(input).some((field) => !fields.has(field))) invalid("version");
  const { locale, deliveryType, expectedTotal, contactMode, paymentMethod, terms } = input;
  if (!locales.includes(locale)) invalid("locale");
  if (!["call", "noCall"].includes(contactMode)) invalid("contactMode");
  if (paymentMethod != null && !["cod", "transfer"].includes(paymentMethod)) invalid("paymentMethod");
  if (input.telegramIntent != null) invalid("telegramIntent");
  if (!Number.isSafeInteger(expectedTotal) || expectedTotal < 0) invalid("expectedTotal");
  if (terms != null && (terms.accepted !== true || terms.locale !== locale)) invalid("terms");
  if (!["warehouse", "courier"].includes(deliveryType)) invalid("deliveryType");
  const courier = deliveryType === "courier";
  return {
    version: 2, locale, ...contact(input), city: text(input.city, "city", 200), deliveryType,
    ...(courier ? {
      street: text(input.street, "street", 200), house: text(input.house, "house", 50),
      apartment: text(input.apartment, "apartment", 50, true),
    } : { warehouses: text(input.warehouses, "warehouses", 300) }),
    items: lines(input.items), promocode: text(input.promocode, "promocode", 100, true),
    otherRecipient: input.otherRecipient == null ? null : contact(input.otherRecipient),
    comment: text(input.comment, "comment", 1000, true), contactMode, paymentMethod: paymentMethod ?? null,
    expectedTotal, terms: terms == null ? null : { accepted: true, locale, revision: text(terms.revision, "terms") },
    telegramIntent: null,
  };
}

const requestHash = (checkout, customerId = null) => "v2." + hash(JSON.stringify([customerId, checkout]));

// Recover the original full hash with the accepted quote and either supported display locale.
function matchesAccepted(acceptedHash, checkout, customerId, receipt) {
  return locales.some((locale) => requestHash({
    ...checkout, locale, expectedTotal: receipt.value,
    terms: checkout.terms && { ...checkout.terms, locale },
  }, customerId) === acceptedHash);
}

function orderData(checkout, idempotencyKey, customerId) {
  const automatic = checkout.contactMode === "noCall";
  return {
    checkoutVersion: 2, revision: 1, contentRevision: 1, idempotencyKey, requestHash: requestHash(checkout, customerId),
    name: checkout.name, lastName: checkout.lastName, phoneNumber: checkout.phone, address: checkout.city,
    department: checkout.warehouses ?? null, deliveryType: checkout.deliveryType, street: checkout.street,
    house: checkout.house, apartment: checkout.apartment, order: checkout.items, promocode: checkout.promocode,
    otherRecipient: checkout.otherRecipient, contactMode: checkout.contactMode,
    paymentMethod: checkout.paymentMethod, comment: checkout.comment,
    termsSnapshot: checkout.terms && { ...checkout.terms, acceptedAt: new Date().toISOString() },
    orderStatus: automatic ? STATUS.confirmed : STATUS.processing,
    ...(automatic && { statusChangedBy: "system", statusChangedAt: new Date() }),
  };
}

module.exports = { matchesAccepted, normalizeCheckout, orderData, requestHash };
