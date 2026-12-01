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

const parseLikesDelta = (value) => (value === 1 || value === -1 ? value : null);

const updateLikesByOdId = (strapi, odId, data) =>
  strapi.query(PRODUCT_UID).updateMany({ where: { odId }, data });

const changeLikesByOdId = async (strapi, odId, delta) => {
  const meta = strapi.db.metadata.get(PRODUCT_UID);
  const likes = meta.attributes.likes.columnName;
  const odIdColumn = meta.attributes.odId.columnName;
  const schema = strapi.db.getSchemaName?.();
  const db = strapi.db.connection;
  const table = schema ? db(meta.tableName).withSchema(schema) : db(meta.tableName);
  const next = db.raw(
    "CASE WHEN COALESCE(??, 0) + ? < 0 THEN 0 WHEN COALESCE(??, 0) + ? > ? THEN ? ELSE COALESCE(??, 0) + ? END",
    [likes, delta, likes, delta, MAX_LIKES, MAX_LIKES, likes, delta]
  );
  const rows = await table
    .where(odIdColumn, odId)
    .update({ [likes]: next }, [likes]);
  if (rows.length === 0) return null;
  return Math.max(...rows.map((row) => Math.round(Number(row[likes]))));
};

const resolveUpdateLikes = async (strapi, { odId, data: input, locale }) => {
  const id = parseOdId(odId);
  const data = parseLikesData(input);
  if (id === null || data === null) {
    throw new errors.ValidationError(
      `Only a likes integer between 0 and ${MAX_LIKES} can be updated`
    );
  }
  const updated = await updateLikesByOdId(strapi, id, data);
  const { toEntityResponse } = strapi.plugin("graphql").service("format")
    .returnTypes;
  return toEntityResponse(updated, {
    args: { odId: id, data, locale },
    resourceUID: PRODUCT_UID,
  });
};

const resolveChangeLikes = async (strapi, { odId, delta }) => {
  const id = parseOdId(odId);
  const change = parseLikesDelta(delta);
  if (id === null || change === null) {
    throw new errors.ValidationError("Likes can only change by 1 or -1");
  }
  const likes = await changeLikesByOdId(strapi, id, change);
  if (likes === null) throw new errors.NotFoundError("Product not found");
  return { likes };
};

module.exports = {
  MAX_LIKES,
  changeLikesByOdId,
  parseLikesData,
  parseLikesDelta,
  parseOdId,
  resolveChangeLikes,
  resolveUpdateLikes,
  updateLikesByOdId,
};
