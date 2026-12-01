// @ts-nocheck
'use strict';

const { createCoreController } = require("@strapi/strapi").factories;
const { errors } = require("@strapi/utils");
const { isPlainObject, parseLikes, parseOdId, setLikes } = require("../utils/likes");

module.exports = createCoreController("api::product.product", ({ strapi }) => ({
  async updateProductByOdId(ctx) {
    const odId = parseOdId(ctx.params.odId);
    const body = ctx.request.body;
    if (!isPlainObject(body) || Object.keys(body).some((key) => key !== "data")) {
      throw new errors.ValidationError("Only data.likes can be updated");
    }
    const likes = parseLikes(body.data);
    const count = await setLikes(strapi, odId, likes);
    if (count === 0) {
      return ctx.notFound();
    }
    ctx.body = { data: { odId, likes } };
  },
}));
