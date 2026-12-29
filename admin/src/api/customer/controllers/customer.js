"use strict";

const { authenticate } = require("../../../customer-account/storefront-routes");

module.exports = ({ strapi }) => ({
  authenticate: (ctx) => authenticate(strapi, ctx),
});
