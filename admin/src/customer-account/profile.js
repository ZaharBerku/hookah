"use strict";

const { AccountError, AVATAR, CUSTOMER, USER } = require("./types");
const { cleanText, validateDelivery } = require("./delivery");
const { normalizeBuyerPhone } = require("./phone");
const { readBenefit } = require("./price-rules");
const { phoneChanged } = require("./claims");

const optional = (clean, error) => (value) => {
  if (value === null || (typeof value === "string" && !value.trim())) return null;
  const result = clean(value);
  if (result === null) throw new AccountError(400, error);
  return result;
};
const name = (value) => cleanText(value, 100);
const fields = {
  name: optional(name, "INVALID_NAME"),
  lastName: optional(name, "INVALID_LAST_NAME"),
  phone: optional(normalizeBuyerPhone, "INVALID_PHONE"),
  defaultDelivery: (value) => {
    const delivery = value === null ? null : validateDelivery(value);
    if (value !== null && !delivery) throw new AccountError(400, "INVALID_DELIVERY");
    return delivery;
  },
};

const findCustomer = ({ strapi, customerId }) => strapi.db.query(CUSTOMER).findOne({ where: { customerId } });

async function readProfile(actor) {
  const { strapi, customerId, userId } = actor;
  const [customer, user, avatar, benefit] = await Promise.all([
    findCustomer(actor),
    strapi.db.query(USER).findOne({ select: ["email"], where: { id: userId, confirmed: true, blocked: false } }),
    strapi.db.query(AVATAR).findOne({ select: ["version"], where: { customerId } }),
    readBenefit(strapi, customerId),
  ]);
  if (customer?.userId !== userId || !user) throw new AccountError(401, "SIGNED_OUT");
  return {
    email: user.email,
    name: customer.name,
    lastName: customer.lastName,
    phoneE164: customer.phoneE164,
    defaultDelivery: customer.defaultDelivery,
    avatarVersion: avatar?.version ?? null,
    profileRevision: customer.profileRevision,
    benefit,
  };
}

async function updateProfile(actor, expectedRevision, patch) {
  const keys = patch !== null && typeof patch === "object" && !Array.isArray(patch) ? Object.keys(patch) : [];
  if (!Number.isInteger(expectedRevision) || expectedRevision < 0 || !keys.length ||
    !keys.every((key) => Object.hasOwn(fields, key))) throw new AccountError(400, "INVALID_INPUT");
  const { phone, ...data } = Object.fromEntries(keys.map((key) => [key, fields[key](patch[key])]));
  const { strapi, customerId } = actor;
  const current = await findCustomer(actor);
  if (current.profileRevision !== expectedRevision) throw new AccountError(409, "STALE_PROFILE");
  if (phone !== undefined) {
    data.phoneE164 = phone;
    if (phone !== current.phoneE164) data.phoneRevision = current.phoneRevision + 1;
  }
  data.profileRevision = expectedRevision + 1;
  await strapi.db.query(CUSTOMER).update({ where: { customerId }, data });
  if (data.phoneRevision !== undefined) await phoneChanged(actor, phone, data.phoneRevision);
  return readProfile(actor);
}

module.exports = { readProfile, updateProfile };
