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
  "telegramIntent", "expectedTotal", "idempotencyKey", "promoQuoteId",
]);

function normalizeCheckout(input) {
  if (input?.version !== 2 || Object.keys(input).some((field) => !fields.has(field))) invalid("version");
  const { locale, deliveryType, expectedTotal, contactMode, paymentMethod, terms } = input;
  if (!locales.includes(locale)) invalid("locale");
  if (!["call", "noCall"].includes(contactMode)) invalid("contactMode");
  if (paymentMethod != null && !["cod", "transfer"].includes(paymentMethod)) invalid("paymentMethod");
  if (input.telegramIntent != null) invalid("telegramIntent");
  if (!Number.isFinite(expectedTotal)) invalid("expectedTotal");
  const expectedKop = Math.round(expectedTotal * 100);
  if (!Number.isSafeInteger(expectedKop) || expectedKop < 0 || expectedKop / 100 !== expectedTotal) invalid("expectedTotal");
  const promocode = text(input.promocode, "promocode", 100, true);
  const { promoQuoteId } = input;
  if (promoQuoteId !== undefined && (!promocode || typeof promoQuoteId !== "string" || !/^[a-f0-9]{64}$/.test(promoQuoteId))) {
    invalid("promoQuoteId");
  }
  if (terms != null && (terms.accepted !== true || terms.locale !== locale)) invalid("terms");
  if (!["warehouse", "courier"].includes(deliveryType)) invalid("deliveryType");
  const courier = deliveryType === "courier";
  return {
    version: 2, locale, ...contact(input), city: text(input.city, "city", 200), deliveryType,
    ...(courier ? {
      street: text(input.street, "street", 200), house: text(input.house, "house", 50),
      apartment: text(input.apartment, "apartment", 50, true),
    } : { warehouses: text(input.warehouses, "warehouses", 300) }),
    items: lines(input.items), promocode,
    otherRecipient: input.otherRecipient == null ? null : contact(input.otherRecipient),
    comment: text(input.comment, "comment", 1000, true), contactMode, paymentMethod: paymentMethod ?? null,
    expectedTotal, terms: terms == null ? null : { accepted: true, locale, revision: text(terms.revision, "terms") },
    telegramIntent: null, ...(promoQuoteId && { promoQuoteId }),
  };
}

const requestHash = (checkout, customerId = null) => "v2." + hash(JSON.stringify([customerId, checkout]));

// Recover the original full hash with the accepted quote and either supported display locale.
function matchesAccepted(acceptedHash, checkout, customerId, receipt, promoQuoteId) {
  return locales.some((locale) => requestHash({
    ...checkout, locale, expectedTotal: receipt.value, promoQuoteId,
    terms: checkout.terms && { ...checkout.terms, locale },
  }, customerId) === acceptedHash);
}

function orderData(checkout, idempotencyKey, customerId) {
  const automatic = checkout.contactMode === "noCall";
  const [first, ...rest] = checkout.items;
  const order = checkout.promoQuoteId ? [{ ...first, promoQuoteId: checkout.promoQuoteId }, ...rest] : checkout.items;
  return {
    checkoutVersion: 2, revision: 1, contentRevision: 1, idempotencyKey, requestHash: requestHash(checkout, customerId),
    name: checkout.name, lastName: checkout.lastName, phoneNumber: checkout.phone, address: checkout.city,
    department: checkout.warehouses ?? null, deliveryType: checkout.deliveryType, street: checkout.street,
    house: checkout.house, apartment: checkout.apartment, order, promocode: checkout.promocode,
    otherRecipient: checkout.otherRecipient, contactMode: checkout.contactMode,
    paymentMethod: checkout.paymentMethod, comment: checkout.comment,
    termsSnapshot: checkout.terms && { ...checkout.terms, acceptedAt: new Date().toISOString() },
    orderStatus: automatic ? STATUS.confirmed : STATUS.processing,
    ...(automatic && { statusChangedBy: "system", statusChangedAt: new Date() }),
  };
}

module.exports = { matchesAccepted, normalizeCheckout, orderData, requestHash };
