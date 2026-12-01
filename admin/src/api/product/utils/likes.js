"use strict";

const { errors } = require("@strapi/utils");

const PRODUCT_UID = "api::product.product";
const MAX_LIKES = 1000000;

const isObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parseOdId = (value) => {
  const odId = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return Number.isSafeInteger(odId) ? odId : null;
};

const parseLikesData = (data) => {
  if (!isObject(data)) return null;
  const keys = Object.keys(data);
  if (keys.length !== 1 || keys[0] !== "likes") return null;
  const { likes } = data;
  return Number.isInteger(likes) && likes >= 0 && likes <= MAX_LIKES
    ? { likes }
    : null;
};

const updateLikesByOdId = (strapi, odId, { likes }) =>
  strapi.db.query(PRODUCT_UID).updateMany({ where: { odId }, data: { likes } });

const resolveUpdateLikes = async (strapi, { odId, data: input, locale }) => {
  const id = parseOdId(odId);
  const data = parseLikesData(input);
  if (id === null || data === null) {
    throw new errors.ValidationError(
      `Only a likes integer between 0 and ${MAX_LIKES} can be updated`
    );
  }
  const { count } = await updateLikesByOdId(strapi, id, data);
  if (count === 0) {
    return { data: null };
  }
  const [row] = await strapi.db.query(PRODUCT_UID).findMany({
    where: {
      odId: id,
      locale: locale ?? (await strapi.plugin("i18n").service("locales").getDefaultLocale()),
    },
    orderBy: { publishedAt: "asc" },
    limit: 1,
  });
  return { data: row ?? null };
};

module.exports = {
  MAX_LIKES,
  parseLikesData,
  parseOdId,
  resolveUpdateLikes,
  updateLikesByOdId,
};
