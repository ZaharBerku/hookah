"use strict";

const { createCoreService } = require("@strapi/strapi").factories;

module.exports = createCoreService("api::order-post.order-post");
