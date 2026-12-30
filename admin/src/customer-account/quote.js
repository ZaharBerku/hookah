"use strict";

const { AccountError, QUOTE } = require("./types");
const { activeRule } = require("./price-rules");
const { fingerprint: sessionFingerprint } = require("./email");
const { priceOrder } = require("../api/order/utils/order-pricing");
const { inputs, freezePromo, selection, ruleTerms, agreement } = require("../order-portal/pricing");
const { pricingFields, checkoutOwnerKey } = require("../order-portal/checkout");
const { secret, hash, PortalError, enabled } = require("../order-portal/types");

const LIFETIME = 10 * 60_000;
const invalid = () => new AccountError(400, "INVALID_INPUT");
const only = (object, allowed) => object && typeof object === "object" && !Array.isArray(object) &&
  Object.keys(object).every((key) => allowed.includes(key));

async function calculate(actor, { lines, promocode, delivery, choice }, rule, trx) {
  const { strapi } = actor;
  const result = await priceOrder(strapi, promocode, lines, { preview: true, personal: true, trx });
  const { items, rows } = result;
  const promo = freezePromo(strapi, result.promo);
  const eligibility = await inputs(strapi, { trx: trx ?? actor.trx, lock: Boolean(trx) }, items, rows, rule, promo);
  const sale = selection(items, promo, rule, eligibility, choice);
  const fingerprint = hash(JSON.stringify([
    delivery?.deliveryType ?? null, ruleTerms(rule), promo, agreement(sale),
    eligibility.map(({ code }) => code?.promoPricing),
  ]));
  return { ...sale, fingerprint };
}

async function remember({ strapi, customerId, sessionVersion }, { quote, fingerprint }) {
  const quoteId = secret();
  const issuedAt = Date.now();
  const expiresAt = issuedAt + LIFETIME;
  await strapi.db.query(QUOTE).create({
    data: { quoteId, expiresAt, customerId, sessionVersion, choice: quote.choice, fingerprint },
  });
  const termsVersion = sessionFingerprint(strapi, "quote", customerId, sessionVersion, fingerprint);
  return { ...quote, quoteId, issuedAt, expiresAt, termsVersion };
}

async function quoteCart(actor, input) {
  const { lines, promocode, delivery, choice } = input;
  if (!enabled(actor.strapi)) throw new AccountError(404, "UNAVAILABLE");
  if (!Array.isArray(lines) || lines.some((line) => !only(line, ["compositeId", "quantity"])) ||
      (promocode != null && (typeof promocode !== "string" || !promocode.trim() || promocode !== promocode.trim())) ||
      (delivery != null && (!only(delivery, ["deliveryType"]) || !["warehouse", "courier"].includes(delivery.deliveryType))) ||
      (choice !== undefined && !["personal", "code", "ordinary"].includes(choice))) throw invalid();
  try {
    return await remember(actor, await calculate(actor, input, await activeRule(actor)));
  } catch (error) {
    const code = error.details?.code;
    if (code === "INVALID_ORDER") throw invalid();
    if (code === "OUT_OF_STOCK") throw new AccountError(409, code);
    if (["PROMOCODE_INVALID", "PROMOCODE_MIN_AMOUNT"].includes(code)) throw new AccountError(422, code);
    throw error;
  }
}

async function pricingContext(actor, checkout) {
  const rule = await activeRule(actor);
  const context = { checkout };
  if (!checkout.pricingVersion && !rule) return context;
  const { strapi, customerId, sessionVersion } = actor;
  if (!customerId) throw new PortalError(409, "TOTAL_CHANGED");
  const stored = checkout.quoteId && await strapi.db.query(QUOTE).findOne({
    where: { quoteId: checkout.quoteId, customerId, sessionVersion },
  });
  context.pricing = async (data, trx) => {
    let sale;
    try {
      sale = await calculate(actor, {
        lines: checkout.items, promocode: checkout.promocode, choice: stored?.choice, delivery: { deliveryType: checkout.deliveryType },
      }, rule, trx);
    } catch (error) {
      if (error.details?.code === "PROMOCODE_MIN_AMOUNT") throw new PortalError(409, "PROMOCODE_CHANGED");
      throw error;
    }
    const { quote, order, privateTerms, fingerprint } = sale;
    if (!quote.canSubmit || !stored || Number(stored.expiresAt) <= Date.now() || stored.fingerprint !== fingerprint ||
        checkout.expectedGoodsKop !== quote.goodsKop || checkout.expectedTotalKop !== quote.totalKop ||
        checkout.packingState !== quote.packingState) {
      context.replacement = () => remember(actor, sale);
      throw new PortalError(409, "TOTAL_CHANGED");
    }
    const promo = privateTerms.promo;
    data.order = order;
    if (["estimated", "unknown"].includes(quote.packingState)) order[0].packingPending = true;
    data.promocode = promo?.name ?? null;
    data.promocodeDiscount = promo?.discount ?? 0;
    data.promoTerms = promo?.terms ?? null;
    data.promocodeSnapshot = promo && {
      name: promo.name, discount: promo.discount, minAmount: promo.minAmount, categories: promo.categories.map((c) => c.name),
    };
    data.stockReserved = false;
    context.sale = {
      quote: { ...quote, quoteId: stored.quoteId, expiresAt: Number(stored.expiresAt) },
      privateTerms: { ...privateTerms, consent: pricingFields(checkout), ownerKey: checkoutOwnerKey(data, customerId) },
    };
  };
  return context;
}

module.exports = { quoteCart, pricingContext };
