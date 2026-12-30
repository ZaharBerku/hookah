"use strict";

const { AccountError, CUSTOMER } = require("./types");
const { fingerprint } = require("./email");
const { resolveCustomer } = require("./sessions");
const { updateProfile } = require("./profile");
const { withOrderRef } = require("../order-portal/access");
const { ownDelivery } = require("../order-portal/recipient");
const { withOrderAccess, enabled, denied, changed, PortalError } = require("../order-portal/types");

function withDelivery(strapi, ref, customer, work) {
  return withOrderAccess(() => withOrderRef(strapi, ref, async (_, record, order) => {
    if (!customer || record.customerId !== customer.customerId || !["manage", "view"].includes(record.access)) throw denied();
    const delivery = ownDelivery(record, order);
    if (!delivery) throw denied();
    const version = fingerprint(strapi, "delivery", ref, customer.sessionVersion, record.revision, delivery);
    return work(delivery, version);
  }));
}

async function previewDelivery(strapi, { ref, customerSessionDigest, sessionVersion }) {
  if (!enabled(strapi)) throw denied();
  const customer = await resolveCustomer(strapi, customerSessionDigest);
  if (!customer) throw denied();
  if (sessionVersion !== customer.sessionVersion) throw changed();
  return withDelivery(strapi, ref, customer, async (delivery, version) => {
    const buyer = await strapi.db.query(CUSTOMER).findOne({
      where: { customerId: customer.customerId }, select: ["profileRevision"],
    });
    if (!buyer || (await resolveCustomer(strapi, customerSessionDigest))?.sessionVersion !== sessionVersion) throw denied();
    return { delivery, version, profileRevision: buyer.profileRevision };
  });
}

async function importDelivery(actor, { fromOrder, patch, expectedRevision }) {
  if (!enabled(actor.strapi) || !patch?.defaultDelivery || Object.keys(patch).length !== 1) {
    throw new AccountError(400, "INVALID_DELIVERY");
  }
  try {
    return await withDelivery(actor.strapi, fromOrder?.ref, actor, (delivery, version) => {
      if (version !== fromOrder.version) throw new AccountError(409, "STALE_ORDER");
      const proposed = patch.defaultDelivery;
      if (proposed.deliveryType !== delivery.deliveryType) throw new AccountError(400, "INVALID_DELIVERY");
      const saved = {
        ...delivery, settlementRef: proposed.settlementRef, deliveryCityRef: proposed.deliveryCityRef,
        cityLabel: proposed.cityLabel,
        ...(delivery.deliveryType === "warehouse" && {
          warehouseRef: proposed.warehouseRef, warehouseLabel: proposed.warehouseLabel,
        }),
      };
      return updateProfile(actor, expectedRevision, { defaultDelivery: saved });
    });
  } catch (error) {
    if (error instanceof PortalError) throw new AccountError(error.status, error.message);
    throw error;
  }
}

module.exports = { previewDelivery, importDelivery };
