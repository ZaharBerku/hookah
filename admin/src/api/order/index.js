"use strict";

const {
  keepOrderStatusInContentManager,
} = require("./utils/content-manager-status");

module.exports = {
  register({ strapi }) {
    keepOrderStatusInContentManager(strapi);
  },
};
