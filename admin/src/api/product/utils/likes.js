"use strict";

const { errors } = require("@strapi/utils");

const PRODUCT_UID = "api::product.product";
const MAX_LIKES = 1_000_000;

const isPlainObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parseOdId = (value) => {
  const odId = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(odId) || odId < 1) {
    throw new errors.ValidationError("odId must be a positive integer");
  }
  return odId;
};

const parseLikes = (data) => {
  if (!isPlainObject(data) || Object.keys(data).some((key) => key !== "likes")) {
    throw new errors.ValidationError("Only likes can be updated");
  }
  const { likes } = data;
  if (!Number.isSafeInteger(likes) || likes < 0 || likes > MAX_LIKES) {
    throw new errors.ValidationError(`likes must be an integer from 0 to ${MAX_LIKES}`);
  }
  return likes;
};

const setLikes = async (strapi, odId, likes) => {
  const { count } = await strapi.db.query(PRODUCT_UID).updateMany({
    where: { odId },
    data: { likes },
  });
  return count;
};

module.exports = { MAX_LIKES, isPlainObject, parseLikes, parseOdId, setLikes };
