"use strict";

const { AUDIT } = require("./types");

const audit = ({ strapi, staffId = null }, customerId, action, reason, orderIds) =>
  strapi.db.query(AUDIT).create({ data: { customerId, staffId, action, reason, orderIds } });

module.exports = { audit };
