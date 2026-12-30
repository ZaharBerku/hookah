"use strict";

const { isIP } = require("node:net");
const { isApiToken } = require("../net/request-gate");
const { withCustomerAccess, AccountError } = require("../customer-account/types");
const { isDigest, resolveCustomer } = require("../customer-account/sessions");
const { previewDelivery } = require("../customer-account/order-delivery");
const { listMyOrders } = require("../customer-account/history");
const { limitIp, limitOrderReadIp, limitOrderReader } = require("../customer-account/limits");
const { ORDER_UID } = require("../api/order/utils/order-domain");
const { prepareCheckout, submitOrder } = require("./submit");
const { activeGuest, openGuest, revokeGuest, readOrder, issueTransferCode, restore } = require("./access");
const { executeOrderAction } = require("./commands");
const { portalCall, denied, enabled, PortalError } = require("./types");

async function limitedQuery(strapi, body) {
  const { ip, sessionDigest, customerSessionDigest } = body;
  await limitOrderReadIp(strapi, ip);
  const customer = await resolveCustomer(strapi, customerSessionDigest);
  const guest = await activeGuest(strapi, sessionDigest);
  if (customer) await limitOrderReader(strapi, "customer", customer.sessionVersion);
  if (guest) await limitOrderReader(strapi, "guest", guest.id);
  if (!customer && !guest) {
    await limitIp(strapi, "portalQuery", ip);
    throw denied();
  }
  try {
    return await operations.portalQuery(strapi, body);
  } catch (error) {
    try {
      await limitIp(strapi, "portalQuery", ip);
    } catch (limit) {
      const lostAccess = error instanceof PortalError && ["ORDER_ACCESS", "SESSION_CHANGED"].includes(error.message);
      if (!lostAccess || !(limit instanceof AccountError) || limit.status !== 429) throw limit;
    }
    throw error;
  }
}

const operations = {
  async portalSession(strapi, body) {
    const { sessionDigest, customerSessionDigest, checkout, sessionVersion, create } = body;
    if (body.logout === true) {
      await revokeGuest(strapi, sessionDigest);
      return { signedOut: true };
    }
    if (!checkout) return openGuest(strapi, sessionDigest, { create: create === true, renew: true });
    return prepareCheckout(strapi, checkout, sessionDigest, customerSessionDigest, sessionVersion, {
      create: create === true, asGuest: body.asGuest === true, accountCookiePresent: body.accountCookiePresent === true,
    });
  },
  async portalSubmit(strapi, body) {
    const { checkout, sessionDigest, customerSessionDigest } = body;
    const saved = await submitOrder(strapi, checkout, sessionDigest, customerSessionDigest, {
      accountCookiePresent: body.accountCookiePresent === true,
      paused: body.paused === true, rateLimited: body.rateLimited === true, replayOnly: body.replayOnly === true,
    });
    const order = await strapi.db.query(ORDER_UID).findOne({
      where: { id: Number(saved.receipt.transaction_id), ...(saved.replayed && { notifiedAt: { $null: true } }) },
      select: ["documentId", "name", "lastName", "phoneNumber", "address", "department", "deliveryType", "street",
        "house", "apartment", "order", "originalItems", "promocode", "promocodeDiscount", "notifiedAt", "orderStatus"],
    });
    return order ? { ...saved, notification: order } : saved;
  },
  portalQuery(strapi, body) {
    if (body.kind !== undefined && !enabled(strapi)) throw denied();
    if (body.kind === "delivery") return previewDelivery(strapi, body);
    if (body.kind === "list" || body.kind === "overview") {
      const { sessionDigest, customerSessionDigest, sessionVersion, filter, cursor, limit } = body;
      return listMyOrders({ strapi, sessionDigest, customerSessionDigest, sessionVersion },
        { filter, cursor, limit, overview: body.kind === "overview" });
    }
    if (body.kind !== undefined && body.kind !== "detail") throw new PortalError(400, "INVALID_QUERY");
    return readOrder(strapi, body, body.ref, { minimal: body.kind === undefined });
  },
  portalAction: (strapi, body) => body.command?.kind === "issueTransferCode"
    ? issueTransferCode(strapi, body.command.ref, body.sessionDigest)
    : executeOrderAction(strapi, body, body.command),
  portalRestore: (strapi, body) => restore(strapi, body.code, body.sessionDigest),
};

function failure(error) {
  if (error instanceof PortalError || error instanceof AccountError) {
    return [error.status, { error: error.message, ...error.details }];
  }
  const { code, items, retryAfterSeconds } = error.details ?? {};
  if (code === "OUT_OF_STOCK") return [409, { error: code, items }];
  if (code === "PROMOCODE_CHANGED") return [409, { error: code }];
  if (code === "ORDER_LIMIT") return [429, { error: code, retryAfterSeconds }];
  if (code === "STOCK_BUSY") return [503, { error: code }];
  if (code === "PROMOCODE_INVALID") return [422, { error: code }];
  if (code === "INVALID_ORDER") return [400, { error: code, fields: ["items"] }];
  return [503, { error: "UPSTREAM_ERROR" }];
}

function portalHandlers(strapi) {
  return Object.fromEntries(Object.entries(operations).map(([name, perform]) => [name, async (ctx) => {
    ctx.set("Cache-Control", "private, no-store");
    try {
      const { auth } = ctx.state;
      const body = ctx.request.body;
      const accountOnly = (name === "portalQuery" || (name === "portalAction" && ["decideProposal", "claimPurchase", "paymentDetails"].includes(body?.command?.kind))) &&
        body?.sessionDigest === undefined && isDigest(body?.customerSessionDigest);
      if (!isApiToken(auth) || auth.credentials?.type !== "custom" || !isIP(body?.ip)) throw denied();
      if ((!accountOnly && !isDigest(body.sessionDigest)) ||
          (body.customerSessionDigest !== undefined && !isDigest(body.customerSessionDigest))) {
        if (name === "portalQuery") await limitIp(strapi, name, body.ip);
        throw denied();
      }
      ctx.body = await withCustomerAccess(() => portalCall.run(true, async () => {
        if (name === "portalQuery") return limitedQuery(strapi, body);
        if (!(name === "portalSession" && body.logout === true)) await limitIp(strapi, name, body.ip);
        return perform(strapi, body);
      }));
    } catch (error) {
      const [status, body] = failure(error);
      if (body.error === "UPSTREAM_ERROR") strapi.log.error("Order portal operation failed");
      ctx.status = status;
      ctx.body = body;
    }
  }]));
}

module.exports = { portalHandlers };
