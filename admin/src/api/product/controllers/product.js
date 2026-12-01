// @ts-nocheck
'use strict';

/**
 * product controller
 */

const { createCoreController } = require("@strapi/strapi").factories;
const {
  MAX_LIKES,
  parseLikesData,
  parseOdId,
  updateLikesByOdId,
} = require("../utils/likes");

module.exports = createCoreController("api::product.product", ({ strapi }) => ({
  async updateProductByOdId(ctx) {
    const odId = parseOdId(ctx.request.params.odId);
    const body = ctx.request.body;
    const isDataOnly =
      typeof body === "object" &&
      body !== null &&
      Object.keys(body).length === 1 &&
      "data" in body;
    const data = isDataOnly ? parseLikesData(body.data) : null;
    if (odId === null || data === null) {
      return ctx.badRequest(
        `Only a likes integer between 0 and ${MAX_LIKES} can be updated`
      );
    }
    const { count } = await updateLikesByOdId(strapi, odId, data);
    return { data: { count } };
  },
}));
