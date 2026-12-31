"use strict";

const { AUDIT } = require("./types");

const audit = ({ strapi, staffId = null }, customerId, action, reason, orderIds) =>
  strapi.db.query(AUDIT).create({ data: { customerId, staffId, action, reason, orderIds } });

function auditPrice({ strapi, staffId = null }, subject, previous, next, reason = "staff_decision") {
  const action = subject.customerId ? "price_rule" : "price_eligibility";
  return strapi.db.query(AUDIT).create({
    data: { ...subject, staffId, action, reason, orderIds: [], previous, next },
  });
}

module.exports = { audit, auditPrice };
